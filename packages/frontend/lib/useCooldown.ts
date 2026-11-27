'use client'
import { useCallback, useEffect, useState } from 'react'

/** Counts down from `start(seconds)` to 0; used to disable "resend code" buttons. */
export function useCooldown() {
    const [left, setLeft] = useState(0)

    useEffect(() => {
        if (left <= 0) return
        const t = setTimeout(() => setLeft((s) => s - 1), 1000)
        return () => clearTimeout(t)
    }, [left])

    const start = useCallback((seconds: number) => setLeft(Math.max(0, Math.ceil(seconds))), [])
    return { left, active: left > 0, start }
}
