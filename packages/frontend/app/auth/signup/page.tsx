'use client'
import { useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import api from '@/lib/api'
import { AuthLayout } from '@/components/auth/AuthLayout'
import { Button } from '@/components/ui/Button'
import { PhoneInput, OTPInput } from '@/components/ui/Input'
import { Divider } from '@/components/ui/index'
import { isValidPhone, parseApiError } from '@/lib/utils'

const SIGNUP_IMAGE = 'https://images.unsplash.com/photo-1541963463532-d68292c34b19?w=1200&h=1600&fit=crop&crop=center'

function ImageCaption() {
    return (
        <div>
            <div className="grid grid-cols-3 gap-2 mb-5">
                {[
                    { n: '₦180K', label: 'Average ajo loss per victim'    },
                    { n: '500+',  label: 'Members already protected'      },
                    { n: '96%',   label: 'On-time payment rate'           },
                ].map((s, i) => (
                    <div key={i} className="bg-white/10 backdrop-blur-sm rounded-xl p-3 border border-white/15">
                        <p className="text-[#00C896] text-base font-bold tracking-tight">{s.n}</p>
                        <p className="text-white/60 text-[10px] leading-tight mt-0.5">{s.label}</p>
                    </div>
                ))}
            </div>
            <p className="text-white/70 text-sm leading-relaxed">
                CircuFi adds the trust layer that rotating savings groups have always needed.
                Join your first circle today.
            </p>
        </div>
    )
}

export default function SignupPage() {
    const router = useRouter()
    const [step, setStep] = useState<'phone' | 'name' | 'otp'>('phone')
    const [phone, setPhone] = useState('')
    const [name, setName] = useState('')
    const [email, setEmail] = useState('')
    const [loading, setLoading] = useState(false)
    const [error, setError] = useState('')
    const [errorCode, setErrorCode] = useState('')

    const handleRegister = async () => {
        setError('')
        setErrorCode('')
        setLoading(true)
        try {
            await api.post('/v1/auth/register', {
                phoneNumber: phone,
                displayName: name,
                email: email || undefined
            })
            router.push(`/auth/verify?phone=${encodeURIComponent(phone)}`)
        } catch (err) {
            const info = parseApiError(err, 'Registration failed. Please try again.')
            setError(info.message)
            setErrorCode(info.code || '')
        } finally {
            setLoading(false)
        }
    }

    if (step === 'phone') return (
        <AuthLayout sideImage={SIGNUP_IMAGE} imageSide="left" imageCaption={<ImageCaption />}>
            <div className="mb-8">
                <h1 className="text-2xl font-bold text-[#0A1628] tracking-tight mb-1">
                    Create your CircuFi account
                </h1>
                <p className="text-sm text-[#8A91A0]">
                    Already have an account?{' '}
                    <Link href="/auth/login" className="text-[#00A07A] font-semibold hover:underline">
                        Log in
                    </Link>
                </p>
            </div>

            {error && (
                <div className="mb-4 p-3 bg-red-50 border border-red-200 rounded-lg">
                    <p className="text-sm text-red-600">{error}</p>
                    {errorCode === 'PHONE_NUMBER_ALREADY_EXISTS' && (
                        <Link href="/auth/login" className="text-sm font-semibold text-[#00A07A] hover:underline">
                            Go to login →
                        </Link>
                    )}
                </div>
            )}

            <div className="flex flex-col gap-4">
                <PhoneInput label="Phone number" value={phone} onChange={setPhone} />

                <Button fullWidth size="lg" disabled={!isValidPhone(phone)} onClick={() => setStep('name')}>
                    Continue
                </Button>

                <Divider label="or sign up with" />

                <div className="grid grid-cols-2 gap-2">
                    <Button variant="secondary" className="gap-2" disabled>
                        <GoogleIcon /> Google
                    </Button>
                    <Button variant="secondary" className="gap-2" disabled>
                        <AppleIcon /> Apple
                    </Button>
                </div>

                <p className="text-[11px] text-[#8A91A0] text-center leading-relaxed">
                    By registering, you agree to our{' '}
                    <Link href="#" className="text-[#00A07A]">Terms of Use</Link> and{' '}
                    <Link href="#" className="text-[#00A07A]">Privacy Policy</Link>
                </p>
            </div>
        </AuthLayout>
    )

    if (step === 'name') return (
        <AuthLayout sideImage={SIGNUP_IMAGE} imageSide="left" imageCaption={<ImageCaption />}>
            <div className="mb-8">
                <h1 className="text-2xl font-bold text-[#0A1628] tracking-tight mb-1">
                    Tell us about yourself
                </h1>
                <p className="text-sm text-[#8A91A0]">
                    We'll use this to personalize your experience
                </p>
            </div>

            {error && (
                <div className="mb-4 p-3 bg-red-50 border border-red-200 rounded-lg">
                    <p className="text-sm text-red-600">{error}</p>
                    {errorCode === 'PHONE_NUMBER_ALREADY_EXISTS' && (
                        <Link href="/auth/login" className="text-sm font-semibold text-[#00A07A] hover:underline">
                            Go to login →
                        </Link>
                    )}
                </div>
            )}

            <div className="flex flex-col gap-4">
                <div>
                    <label className="text-xs font-medium text-[#0A1628] block mb-1.5">Full name</label>
                    <input
                        type="text"
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                        placeholder="John Doe"
                        className="cf-input"
                    />
                </div>

                <div>
                    <label className="text-xs font-medium text-[#0A1628] block mb-1.5">
                        Email <span className="text-[#8A91A0] font-normal">(optional)</span>
                    </label>
                    <input
                        type="email"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        placeholder="john@example.com"
                        className="cf-input"
                    />
                </div>

                <div className="flex gap-2">
                    <Button variant="secondary" size="lg" className="flex-1" onClick={() => setStep('phone')}>
                        ← Back
                    </Button>
                    <Button
                        fullWidth
                        size="lg"
                        className="flex-1"
                        disabled={!name.trim()}
                        loading={loading}
                        onClick={handleRegister}
                    >
                        Create account
                    </Button>
                </div>
            </div>
        </AuthLayout>
    )

    return null
}

function GoogleIcon() {
    return (
        <svg className="w-4 h-4 flex-shrink-0" viewBox="0 0 24 24">
            <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"/>
            <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"/>
            <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"/>
            <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"/>
        </svg>
    )
}

function AppleIcon() {
    return (
        <svg className="w-4 h-4 flex-shrink-0" viewBox="0 0 24 24" fill="currentColor">
            <path d="M18.71 19.5c-.83 1.24-1.71 2.45-3.05 2.47-1.34.03-1.77-.79-3.29-.79-1.53 0-2 .77-3.27.82-1.31.05-2.3-1.32-3.14-2.53C4.25 17 2.94 12.45 4.7 9.39c.87-1.52 2.43-2.48 4.12-2.51 1.28-.02 2.5.87 3.29.87.78 0 2.26-1.07 3.8-.91.65.03 2.47.26 3.64 1.98-.09.06-2.17 1.28-2.15 3.81.03 3.02 2.65 4.03 2.68 4.04-.03.07-.42 1.44-1.38 2.83M13 3.5c.73-.83 1.94-1.46 2.94-1.5.13 1.17-.34 2.35-1.04 3.19-.69.85-1.83 1.51-2.95 1.42-.15-1.15.41-2.35 1.05-3.11z"/>
        </svg>
    )
}
