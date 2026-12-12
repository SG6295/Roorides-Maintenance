// The three rating faces of Feedback pending (MAIN-221), drawn rather than emoji so they read
// the same on every phone.

import { faceOf } from '../../constants/ratingFaces'

export default function RatingFace({ value, active = true, size = 32 }) {
    const face = faceOf(value)
    const stroke = active && face ? face.stroke : '#6b7280'
    return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={stroke} strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
            <circle cx="12" cy="12" r="9" />
            <circle cx="9" cy="10" r=".9" fill={stroke} />
            <circle cx="15" cy="10" r=".9" fill={stroke} />
            <path d={face?.mouth ?? ''} />
        </svg>
    )
}
