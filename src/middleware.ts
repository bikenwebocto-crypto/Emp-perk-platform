import { createServerClient } from "@supabase/ssr";
import { NextRequest, NextResponse } from "next/server";
import {
  BLOCKED_ADMIN_PATHS,
  canAdminAccessPath,
  canAdminCallApi,
  canCompanyAdminCallAdminApi,
  adminLandingPath,
} from "@/lib/access/account-access";
import { hasVerifiedTotpFactor, requiresMfaForRole } from "@/lib/auth/mfa";
import { getAppUrl } from "@/lib/app-url";
import {
  COMPANY_ACCESS_PENDING_MESSAGE,
  isCompanyAccessPending,
} from "@/lib/access/company-access";

const ROLE_DASHBOARD_MAP: Record<string, string> = {
  SUPER_ADMIN: "/admin",
  COMPANY_ADMIN: "/company",
  MERCHANT: "/merchant",
  EMPLOYEE: "/employee",
};

const ROLE_ACCESS_MAP: Record<string, string[]> = {
  SUPER_ADMIN: ["/admin"],
  COMPANY_ADMIN: ["/company"],
  MERCHANT: ["/merchant"],
  EMPLOYEE: ["/employee"],
};

interface RoleInfo {
  role: string;
  /** AdminUser.role for admin accounts (decides which /admin pages open). */
  adminRole: string | null;
  companyStatus: string | null;
  /** Merchant left Perks & More: dashboard is read-only for 30 days. */
  merchantReadOnly?: boolean;
}

// Per-instance cache of the account role. Middleware runs on the Edge runtime,
// in a different isolate from the Node API routes that change roles (e.g.
// promoteEmployeeToCompanyAdmin), so those routes cannot invalidate this map.
// Keep the TTL short so a role change is picked up within 30s; the dashboard
// shell also redirects on the client from the live /api/auth/me user.
const roleCache = new Map<string, RoleInfo & { timestamp: number }>();
const CACHE_TTL = 30 * 1000;

function matchesPathPrefix(pathname: string, prefix: string): boolean {
  return pathname === prefix || pathname.startsWith(`${prefix}/`)
}

const PUBLIC_API_ROUTES = [
  "/api/auth/sync-admin",
  "/api/auth/logout",
  "/api/auth/session",
  "/api/auth/signup", // public self sign-up (merchant only) from the login page
  "/api/auth/invite/complete", // set first password from a signed invite link (token checked in-route)
  "/api/firebase-config",
  "/api/webhooks",
  "/api/health",
  "/api/categories",
  "/api/leads",
  "/api/demo-bookings", // public "Book a Demo" form + availability; /api/admin/demo-bookings stays protected
  "/api/cron", // protected by CRON_SECRET inside each route
];

async function fetchRole(
  supabase: ReturnType<typeof createServerClient>,
  email: string,
  request: NextRequest,
): Promise<RoleInfo | null> {
  const cached = roleCache.get(email);
  if (
    cached &&
    cached.role !== "COMPANY_ADMIN" &&
    cached.role !== "EMPLOYEE" &&
    Date.now() - cached.timestamp < CACHE_TTL
  ) {
    return { role: cached.role, adminRole: cached.adminRole, companyStatus: cached.companyStatus, merchantReadOnly: cached.merchantReadOnly };
  }

  try {
    const { data: { session } } = await supabase.auth.getSession()
    if (!session?.access_token) return null

    const res = await fetch(new URL("/api/auth/session", request.url), {
      headers: {
        Authorization: `Bearer ${session.access_token}`,
        "x-middleware-email": email,
        "Content-Type": "application/json",
      },
      cache: "no-store",
    })
    if (!res.ok) return null

    const data = await res.json()
    const role: string | undefined = data.user?.role
    const adminRole: string | null = data.user?.adminRole ?? null
    const companyStatus: string | null = data.user?.companyStatus ?? null
    const merchantReadOnly: boolean = data.user?.merchantReadOnly === true
    if (role) {
      if (role !== "COMPANY_ADMIN" && role !== "EMPLOYEE") {
        roleCache.set(email, { role, adminRole, companyStatus, merchantReadOnly, timestamp: Date.now() })
      }
      return { role, adminRole, companyStatus, merchantReadOnly }
    }
    return null
  } catch {
    return null
  }
}

// User-facing redirects must use the public origin. In the standalone server
// request.url carries the container's own host (ip-…ec2.internal on ECS).
// Missing env falls back to the request origin rather than failing every page.
function publicOrigin(request: NextRequest): string {
  try {
    return getAppUrl()
  } catch (err) {
    console.error("[middleware] NEXT_PUBLIC_APP_URL missing; using request origin", err)
    return request.nextUrl.origin
  }
}

export async function middleware(request: NextRequest) {
  const pathname = request.nextUrl.pathname
  const publicUrl = (path: string) => new URL(path, publicOrigin(request))

  if (pathname === "/") {
    return NextResponse.redirect(publicUrl("/login"))
  }
  if (pathname === "/login" || pathname === "/auth/callback") {
    return NextResponse.next()
  }

  const isProtected = ["/admin", "/merchant", "/company", "/employee"].some((p) =>
    matchesPathPrefix(pathname, p),
  )
  const isApiRoute = pathname.startsWith("/api")

  // Paid banners are hidden for merchants in V1: no page, no API.
  if (pathname.startsWith("/api/merchant/banners")) {
    return NextResponse.json(
      { success: false, error: { code: "NOT_FOUND", message: "Not found" } },
      { status: 404 },
    )
  }
  if (pathname.startsWith("/merchant/banners")) {
    return NextResponse.redirect(publicUrl("/merchant"))
  }

  if (!isProtected && !isApiRoute) {
    return NextResponse.next()
  }

  // Correlation id for audit rows and logs. A client-supplied id is kept only
  // when it is well-formed; otherwise a fresh one is generated.
  const incomingRequestId = request.headers.get("x-request-id")
  const requestId =
    incomingRequestId && /^[A-Za-z0-9-]{8,64}$/.test(incomingRequestId)
      ? incomingRequestId
      : crypto.randomUUID()
  const requestHeaders = new Headers(request.headers)
  requestHeaders.set("x-request-id", requestId)

  const isPublicApi = isApiRoute && PUBLIC_API_ROUTES.some((p) => pathname.startsWith(p))
  if (isPublicApi) {
    const publicResponse = NextResponse.next({ request: { headers: requestHeaders } })
    publicResponse.headers.set("x-request-id", requestId)
    return publicResponse
  }

  const response = NextResponse.next({
    request: { headers: requestHeaders },
  })
  response.headers.set("x-request-id", requestId)

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
    {
      cookies: {
        getAll() { return request.cookies.getAll() },
        setAll(cookiesToSet: { name: string; value: string; options?: any }[]) {
          cookiesToSet.forEach(({ name, value, options }) => {
            response.cookies.set(name, value!, options ?? {})
          })
        },
      },
    },
  )

  // Bearer-token auth (mobile API clients) takes priority over cookies.
  const authHeader = request.headers.get("Authorization")
  const bearerToken = authHeader?.startsWith("Bearer ")
    ? authHeader.slice(7).trim()
    : null

  const { data: { user } } = bearerToken
    ? await supabase.auth.getUser(bearerToken)
    : await supabase.auth.getUser()
  if (!user) {
    if (isApiRoute) {
      return NextResponse.json(
        { success: false, error: 'Unauthorized' },
        { status: 401 }
      )
    }
    const loginUrl = publicUrl("/login")
    loginUrl.searchParams.set("redirectTo", pathname)
    return NextResponse.redirect(loginUrl)
  }

  // For API routes: just set auth headers and pass through. SUPPORT_ADMIN is
  // restricted to the tickets UI, so every /api/admin/* route it does not
  // explicitly need (notifications, sidebar counts) is rejected here. Ticket
  // APIs live under /api/complaints/admin and are gated in-route.
  if (isApiRoute) {
    const isPrivilegedApiRoute =
      pathname.startsWith("/api/admin/") ||
      pathname.startsWith("/api/company/") ||
      pathname.startsWith("/api/merchant/") ||
      pathname.startsWith("/api/employee/")

    if (isPrivilegedApiRoute) {
      const roleInfo = await fetchRole(supabase, user.email!, request)
      if (
        pathname.startsWith("/api/employee") &&
        roleInfo?.role === "EMPLOYEE" &&
        (!roleInfo.companyStatus || roleInfo.companyStatus !== "ACTIVE")
      ) {
        return NextResponse.json(
          {
            success: false,
            error: {
              code: "COMPANY_INACTIVE",
              message: "Your company's access is currently inactive.",
              companyStatus: roleInfo.companyStatus,
            },
          },
          { status: 403 },
        )
      }
      // Merchant who left: read-only dashboard. Only reads (and notification
      // read-marking) pass; every other write is refused.
      if (
        pathname.startsWith("/api/merchant/") &&
        roleInfo?.role === "MERCHANT" &&
        roleInfo.merchantReadOnly &&
        !["GET", "HEAD", "OPTIONS"].includes(request.method) &&
        !pathname.startsWith("/api/merchant/notifications")
      ) {
        return NextResponse.json(
          {
            success: false,
            error: {
              code: "MERCHANT_READ_ONLY",
              message: "Your account is read-only because you have left Perks & More.",
            },
          },
          { status: 403 },
        )
      }
      if (
        pathname.startsWith("/api/company/") &&
        roleInfo?.role === "COMPANY_ADMIN" &&
        isCompanyAccessPending(roleInfo.companyStatus)
      ) {
        return NextResponse.json(
          {
            success: false,
            error: {
              code: "COMPANY_INACTIVE",
              message: COMPANY_ACCESS_PENDING_MESSAGE,
              companyStatus: roleInfo.companyStatus,
            },
          },
          { status: 403 },
        )
      }
      if (
        pathname.startsWith("/api/admin/") &&
        !canAdminCallApi(roleInfo?.adminRole, pathname) &&
        !canCompanyAdminCallAdminApi(roleInfo?.role, pathname)
      ) {
        return NextResponse.json(
          { success: false, error: { code: "FORBIDDEN", message: "Forbidden" } },
          { status: 403 },
        )
      }

      if (requiresMfaForRole(roleInfo?.role)) {
        const { data: factors } = await supabase.auth.mfa.listFactors()
        const hasTotp = hasVerifiedTotpFactor(factors)
        const { data: assurance } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();

        if (!hasTotp || assurance?.currentLevel !== "aal2") {
          return NextResponse.json(
            { success: false, error: { code: "MFA_REQUIRED", message: "MFA verification required." } },
            { status: 403 },
          )
        }
      }
    }
    requestHeaders.set("x-auth-email", user.email!)
    response.headers.set("x-auth-email", user.email!)
    return response
  }

  // For page routes: full role-based access check
  const roleInfo = await fetchRole(supabase, user.email!, request)
  const role = roleInfo?.role

  if (!role) {
    await supabase.auth.signOut()
    const loginUrl = publicUrl("/login")
    loginUrl.searchParams.set("error", "Your account role is not configured.")
    return NextResponse.redirect(loginUrl)
  }

  if (
    role === "COMPANY_ADMIN" &&
    isCompanyAccessPending(roleInfo?.companyStatus) &&
    matchesPathPrefix(pathname, "/company")
  ) {
    return NextResponse.redirect(publicUrl("/company-access-pending"))
  }

  if (
    role === "EMPLOYEE" &&
    (!roleInfo.companyStatus || roleInfo.companyStatus !== "ACTIVE") &&
    matchesPathPrefix(pathname, "/employee")
  ) {
    const loginUrl = publicUrl("/login")
    loginUrl.searchParams.set("error", "Your company's access is currently inactive.")
    return NextResponse.redirect(loginUrl)
  }

  if (requiresMfaForRole(role)) {
    const { data: factors } = await supabase.auth.mfa.listFactors()
    const hasTotp = hasVerifiedTotpFactor(factors)
    const { data: assurance } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();

    if (!hasTotp) {
      return NextResponse.redirect(publicUrl("/mfa/setup"))
    }

    if (assurance?.currentLevel !== "aal2") {
      return NextResponse.redirect(publicUrl("/mfa/verify"))
    }
  }

  const allowedPaths = ROLE_ACCESS_MAP[role] ?? ["/employee"]
  const hasAccess = allowedPaths.some((path) => matchesPathPrefix(pathname, path))
  if (!hasAccess) {
    return NextResponse.redirect(
      publicUrl(ROLE_DASHBOARD_MAP[role] ?? "/employee"),
    )
  }

  // Admin permission level: each admin role only opens its own /admin pages.
  // SUPPORT_ADMIN has no overview, so it is sent to its tickets list instead.
  if (
    pathname.startsWith("/admin") &&
    (
      BLOCKED_ADMIN_PATHS.some((p) => pathname === p || pathname.startsWith(p + "/")) ||
      (role === "SUPER_ADMIN" && !canAdminAccessPath(roleInfo?.adminRole, pathname))
    )
  ) {
    return NextResponse.redirect(publicUrl(adminLandingPath(roleInfo?.adminRole)))
  }

  requestHeaders.set("x-auth-role", role)
  requestHeaders.set("x-auth-email", user.email!)

  response.headers.set("x-auth-role", role)
  response.headers.set("x-auth-email", user.email!)
  return response
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)",
  ],
};
