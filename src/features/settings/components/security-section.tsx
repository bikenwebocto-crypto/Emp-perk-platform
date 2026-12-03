'use client'
import { RequiredMark } from '@/components/ui/info-tip'
import { useState } from 'react'
import { SettingsForm } from './settings-form'
import { LoadingButton } from '@/components/ui/loading-button'
import { Input } from '@/components/ui/input'

interface SecuritySectionProps {
  onPasswordChange: (data: { currentPassword: string; newPassword: string }) => void
  disabled?: boolean
  loading?: boolean
}

export function SecuritySection({ onPasswordChange, disabled, loading }: SecuritySectionProps) {
  const [currentPassword, setCurrentPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    onPasswordChange({ currentPassword, newPassword })
    setCurrentPassword('')
    setNewPassword('')
  }

  return (
    <SettingsForm title="Security" description="Update your password">
      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="space-y-1.5">
          <label className="text-sm font-medium" htmlFor="current-password">Current Password<RequiredMark /></label>
          <Input
            id="current-password"
            type="password"
            value={currentPassword}
            onChange={(e) => setCurrentPassword(e.target.value)}
            required
          />
        </div>
        <div className="space-y-1.5">
          <label className="text-sm font-medium" htmlFor="new-password">New Password<RequiredMark /></label>
          <Input
            id="new-password"
            type="password"
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
            required
          />
        </div>
        <LoadingButton type="submit" disabled={disabled} loading={loading} loadingText="Changing...">Change Password</LoadingButton>
      </form>
    </SettingsForm>
  )
}
