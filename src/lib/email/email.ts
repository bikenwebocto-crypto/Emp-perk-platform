import nodemailer from 'nodemailer';
import { filterAllowedRecipients } from './recipient-allowlist';

interface EmailConfig {
  host: string;
  port: number;
  secure: boolean;
  auth: {
    user: string;
    pass: string;
  };
}

interface SendEmailOptions {
  to: string | string[];
  subject: string;
  html: string;
  from?: string;
  cc?: string | string[];
  bcc?: string | string[];
  replyTo?: string;
  attachments?: Array<{
    filename: string;
    content: string | Buffer;
    contentType?: string;
  }>;
}

interface SendEmailResult {
  success: boolean;
  messageId?: string;
  error?: string;
  /** Set when the message was deliberately not sent (e.g. 'not_allowlisted'). */
  skipped?: string;
}

function getEmailConfig(): EmailConfig {
  const host = process.env.SMTP_HOST;
  const port = process.env.SMTP_PORT;
  const user = process.env.SMTP_USER;
  const pass = process.env.SMTP_PASS;

  if (!host || !port || !user || !pass) {
    throw new Error(
      'Email configuration missing. Required environment variables: SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS'
    );
  }

  return {
    host,
    port: parseInt(port, 10),
    secure: process.env.SMTP_SECURE === 'true',
    auth: {
      user,
      pass,
    },
  };
}

function createTransporter() {
  const config = getEmailConfig();

  console.log('[EMAIL_PROVIDER] Transporter created', {
    host: config.host,
    port: config.port,
    secure: config.secure,
    user: config.auth.user,
  });

  return nodemailer.createTransport({
    host: config.host,
    port: config.port,
    secure: config.secure,
    auth: config.auth,
    // Callers await sendEmail inside API requests; without these, nodemailer's
    // defaults let a slow or refusing SMTP server hold a request for ~1 minute.
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 15_000,
  });
}

function htmlToPlainText(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n\n')
    .replace(/<\/tr>/gi, '\n')
    .replace(/<\/td>/gi, ' | ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#039;/g, "'")
    .replace(/\n\s*\n\s*\n/g, '\n\n')
    .trim()
}

/** Sends an email and, if delivery fails, alerts the team and related admins. */
async function sendEmail(input: SendEmailOptions): Promise<SendEmailResult> {
  const result = await deliver(input);
  // Skipped messages were held back on purpose, so they are not failures.
  if (!result.success && !result.skipped) {
    try {
      const { alertEmailFailure } = await import('./failure-alert');
      await alertEmailFailure(
        {
          to: Array.isArray(input.to) ? input.to : [input.to],
          subject: input.subject,
          reason: result.error ?? 'Unknown error',
        },
        deliver
      );
    } catch (error) {
      console.error('[EMAIL_PROVIDER] Failure alert could not be raised', error);
    }
  }
  return result;
}

async function deliver(input: SendEmailOptions): Promise<SendEmailResult> {
  // Single choke point for outbound mail: staging recipient allowlist.
  const to = filterAllowedRecipients(input.to) ?? [];
  if (to.length === 0) {
    console.warn('[EMAIL_PROVIDER] Skipped', { reason: 'not_allowlisted', subject: input.subject });
    return { success: false, skipped: 'not_allowlisted', error: 'not_allowlisted' };
  }
  const options: SendEmailOptions = {
    ...input,
    to,
    cc: filterAllowedRecipients(input.cc),
    bcc: filterAllowedRecipients(input.bcc),
  };

  console.log('[EMAIL_PROVIDER] Sending email', {
    to: Array.isArray(options.to) ? options.to.join(', ') : options.to,
    subject: options.subject,
    htmlLength: options.html.length,
  });

  try {
    const transporter = createTransporter();

    const fromAddress = options.from || process.env.SMTP_FROM || 'hello@perksandmore.com';
    // Without a display name, inboxes show the address's local part ("no-reply").
    // SMTP_FROM may already be in "Name <address>" form; then it is used as is.
    const fromName = process.env.SMTP_FROM_NAME?.trim() || 'Perks & More';
    const from = fromAddress.includes('<') ? fromAddress : { name: fromName, address: fromAddress };
    const replyTo = options.replyTo || process.env.SMTP_REPLY_TO || 'hello@perksandmore.com';

    if (!from) {
      throw new Error('From address not specified. Set SMTP_FROM or use default hello@perksandmore.com');
    }

    const mailOptions = {
      from,
      to: Array.isArray(options.to) ? options.to.join(', ') : options.to,
      subject: options.subject,
      html: options.html,
      text: htmlToPlainText(options.html),
      cc: options.cc ? (Array.isArray(options.cc) ? options.cc.join(', ') : options.cc) : undefined,
      bcc: options.bcc ? (Array.isArray(options.bcc) ? options.bcc.join(', ') : options.bcc) : undefined,
      replyTo,
      attachments: options.attachments,
    };

    console.log('[EMAIL_PROVIDER] Calling transporter.sendMail');

    const info = await transporter.sendMail(mailOptions);

    console.log('[EMAIL_PROVIDER] Success', {
      to: mailOptions.to,
      messageId: info.messageId,
      response: info.response,
      accepted: info.accepted,
      rejected: info.rejected,
    });

    return {
      success: true,
      messageId: info.messageId,
    };
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : 'Unknown error occurred';
    const errorCode = error instanceof Error && 'code' in error ? (error as any).code : undefined;

    console.error('[EMAIL_PROVIDER] Failed', {
      error: errorMessage,
      code: errorCode,
      name: error instanceof Error ? error.name : undefined,
      stack: error instanceof Error ? error.stack?.split('\n').slice(0, 3).join('\n') : undefined,
    });

    return {
      success: false,
      error: errorMessage,
    };
  }
}

async function verifyConfiguration(): Promise<boolean> {
  try {
    const transporter = createTransporter();
    await transporter.verify();
    console.log('[EMAIL_PROVIDER] Configuration verified successfully');
    return true;
  } catch (error) {
    console.error('[EMAIL_PROVIDER] Configuration verification failed:', error);
    return false;
  }
}

export const emailService = {
  sendEmail,
  verifyConfiguration,
};

export type { SendEmailOptions, SendEmailResult, EmailConfig };
