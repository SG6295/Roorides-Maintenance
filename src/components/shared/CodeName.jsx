import { formatPartCode, supplierCode, isLegacySupplier, LEGACY_SUPPLIER_HINT } from '../../utils/codeLabels'

/**
 * A part or supplier name with its code in front (MAIN-196): "PRT-57 · Engine Oil",
 * "SUP-5 · Sri Balaji Motors". Text helpers for exports and messages are in
 * src/utils/codeLabels.js; this is the on-screen version.
 */
export function Code({ children, title }) {
    return (
        <span
            className={`font-mono text-[0.92em] text-gray-500 whitespace-nowrap${title ? ' cursor-help underline decoration-dotted underline-offset-2' : ''}`}
            title={title}
        >
            {children}
        </span>
    )
}

export function PartName({ name, code, className = '' }) {
    const c = formatPartCode(code)
    return (
        <span className={className}>
            {c && <><Code>{c}</Code>{' · '}</>}
            {name}
        </span>
    )
}

/** `name` alone with no `number` is a typed (legacy) supplier: its code reads NA. */
export function SupplierName({ name, number, className = '' }) {
    if (!name && (number === null || number === undefined)) return <span className={className}>—</span>
    return (
        <span className={className}>
            <SupplierCode name={name} number={number} />{' · '}{name}
        </span>
    )
}

/** Just the code, for a Code column: SUP-5, or NA explained on mouse-over. */
export function SupplierCode({ name, number }) {
    if (!name && (number === null || number === undefined)) return <span className="text-gray-400">—</span>
    return <Code title={isLegacySupplier(name, number) ? LEGACY_SUPPLIER_HINT : undefined}>{supplierCode(number)}</Code>
}

export function PartCode({ code }) {
    const c = formatPartCode(code)
    return c ? <Code>{c}</Code> : <span className="text-gray-400">—</span>
}
