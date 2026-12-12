// The three rating faces of Feedback pending (MAIN-221): mouth shape and colours per rating.

export const RATING_FACES = [
    { value: 'Good', mouth: 'M8 14.5c1 1.5 2.4 2.2 4 2.2s3-.7 4-2.2', stroke: '#16a34a', text: 'text-green-700', bg: 'bg-green-50', border: 'border-green-600' },
    { value: 'Ok', mouth: 'M8.5 15.5h7', stroke: '#ca8a04', text: 'text-yellow-700', bg: 'bg-yellow-50', border: 'border-yellow-500' },
    { value: 'Bad', mouth: 'M8 16.5c1-1.4 2.4-2.1 4-2.1s3 .7 4 2.1', stroke: '#dc2626', text: 'text-red-700', bg: 'bg-red-50', border: 'border-red-600' },
]

export function faceOf(value) {
    return RATING_FACES.find(f => f.value === value) ?? null
}
