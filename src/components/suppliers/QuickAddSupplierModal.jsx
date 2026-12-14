import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { XMarkIcon } from '@heroicons/react/24/outline'
import { useAuth } from '../../hooks/useAuth'
import { useQuickAddSupplier } from '../../hooks/useSuppliers'
import { supabase } from '../../lib/supabase'
import { useConfirm } from '../../hooks/useFeedback'
import { checkSupplierPan, useTdsRates } from '../../hooks/useTds'
import { NO_PAN_HINT, normalizePan, panProblem } from '../../utils/tds'

const EMPTY_FORM = {
  entity_name: '',
  owner_name: '',
  owner_contact: '',
  registered_office_address: '',
  nature_of_work: '',
}

function isFormDirty(form, initial) {
  return Object.keys(form).some((k) => form[k].trim() !== initial[k].trim())
}

/**
 * `initialName` prefills the supplier name — the text typed into a supplier picker
 * before choosing to add one. It is read when the modal mounts.
 */
export default function QuickAddSupplierModal({ isOpen, onClose, onSuccess, initialName = '' }) {
  const confirm = useConfirm()
  const { userProfile } = useAuth()
  const quickAdd = useQuickAddSupplier()

  const [initialForm] = useState(() => ({ ...EMPTY_FORM, entity_name: initialName }))
  const [form, setForm] = useState(initialForm)
  const [submitError, setSubmitError] = useState(null)
  // MAIN-222: optional; checked here and by the database (format, 4th letter, not another supplier's).
  const [pan, setPan] = useState('')
  const [panError, setPanError] = useState(null)
  const { data: tdsRates } = useTdsRates()

  const { data: nowSuggestions = [] } = useQuery({
    queryKey: ['suppliers', 'nature_of_work_suggestions'],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('suppliers')
        .select('nature_of_work')
        .not('nature_of_work', 'is', null)
      if (error) return []
      const unique = [...new Set(data.map((r) => r.nature_of_work).filter(Boolean))].sort()
      return unique
    },
    staleTime: 5 * 60 * 1000,
  })

  if (!isOpen) return null

  const set = (field, value) => setForm((f) => ({ ...f, [field]: value }))

  const allFilled = Object.values(form).every((v) => v.trim() !== '')

  const handleClose = async () => {
    if ((isFormDirty(form, initialForm) || pan.trim()) && !(await confirm({
      title: 'Discard changes?',
      message: 'The supplier details you typed will be lost.',
      confirmLabel: 'Discard',
    }))) return
    setForm(initialForm)
    setSubmitError(null)
    setPan('')
    setPanError(null)
    onClose()
  }

  const handleSubmit = async (e) => {
    e.preventDefault()
    setSubmitError(null)
    const typedPan = normalizePan(pan)
    let problem = panProblem(typedPan, tdsRates)
    if (!problem && typedPan) {
      try {
        problem = (await checkSupplierPan(typedPan))?.message ?? null
      } catch (err) {
        problem = err.message
      }
    }
    if (problem) {
      setPanError(problem)
      return
    }
    try {
      const newSupplier = await quickAdd.mutateAsync({
        entity_name: form.entity_name.trim(),
        owner_name: form.owner_name.trim(),
        owner_contact: form.owner_contact.trim(),
        registered_office_address: form.registered_office_address.trim(),
        nature_of_work: form.nature_of_work.trim(),
        pan_number: typedPan || null,
        created_by: userProfile?.id ?? null,
        submitted_by: userProfile?.name || userProfile?.email || 'Unknown',
      })
      setForm(EMPTY_FORM)
      setSubmitError(null)
      setPan('')
      onSuccess(newSupplier)
      onClose()
    } catch (err) {
      // A PAN the database refused (e.g. taken a moment ago) goes under its box.
      if (['PAN_FORMAT', 'PAN_LETTER', 'PAN_TAKEN'].includes(err.hint)) setPanError(err.message)
      else setSubmitError(err.message || 'Failed to add supplier. Please try again.')
    }
  }

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
      <div className="bg-white rounded-xl shadow-2xl w-full max-w-lg flex flex-col max-h-[90vh]">

        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-gray-200 shrink-0">
          <div>
            <h2 className="text-base font-semibold text-gray-900">Quick Add Supplier</h2>
            <p className="text-xs text-gray-500 mt-0.5">
              Added as approved — finish full registration later via the Suppliers page.
            </p>
          </div>
          <button
            type="button"
            onClick={handleClose}
            className="text-gray-400 hover:text-gray-600 transition-colors"
          >
            <XMarkIcon className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <form onSubmit={handleSubmit} className="flex flex-col flex-1 overflow-hidden">
          <div className="overflow-y-auto flex-1 px-6 py-5 space-y-4">

            {submitError && (
              <div className="rounded-lg bg-red-50 border border-red-200 px-4 py-3 text-sm text-red-700">
                {submitError}
              </div>
            )}

            <Field label="Entity Name" required>
              <input
                type="text"
                value={form.entity_name}
                onChange={(e) => set('entity_name', e.target.value)}
                placeholder="e.g. Ravi Auto Works"
                className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </Field>

            <Field label="Owner / Proprietor Name" required>
              <input
                type="text"
                value={form.owner_name}
                onChange={(e) => set('owner_name', e.target.value)}
                placeholder="e.g. Ravi Kumar"
                className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </Field>

            <Field label="Owner Contact Number" required>
              <input
                type="tel"
                value={form.owner_contact}
                onChange={(e) => set('owner_contact', e.target.value)}
                placeholder="e.g. 9876543210"
                className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </Field>

            <Field label="Registered Office Address" required>
              <textarea
                rows={3}
                value={form.registered_office_address}
                onChange={(e) => set('registered_office_address', e.target.value)}
                placeholder="e.g. 12, Industrial Estate, Chennai - 600032"
                className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 resize-none"
              />
            </Field>

            <Field label="Nature of Work" required>
              <input
                type="text"
                list="now-suggestions"
                value={form.nature_of_work}
                onChange={(e) => set('nature_of_work', e.target.value)}
                placeholder="e.g. AC Repair, Tyre Replacement"
                className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
              {nowSuggestions.length > 0 && (
                <datalist id="now-suggestions">
                  {nowSuggestions.map((s) => (
                    <option key={s} value={s} />
                  ))}
                </datalist>
              )}
            </Field>

            <Field label="PAN (optional)">
              <input
                type="text"
                value={pan}
                maxLength={12}
                onChange={(e) => { setPan(e.target.value.toUpperCase()); setPanError(null) }}
                placeholder="e.g. ABCPR1234K"
                className={`w-full border rounded-lg px-3 py-2 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-blue-500 ${panError ? 'border-red-400' : 'border-gray-300'}`}
              />
              {panError
                ? <p className="mt-1 text-xs text-red-600">{panError}</p>
                : <p className="mt-1 text-xs text-gray-500">{NO_PAN_HINT}</p>}
            </Field>

          </div>

          {/* Footer */}
          <div className="flex items-center justify-end gap-3 px-6 py-4 border-t border-gray-200 shrink-0">
            <button
              type="button"
              onClick={handleClose}
              className="px-4 py-2 text-sm font-medium text-gray-700 border border-gray-300 rounded-lg hover:bg-gray-50 transition-colors"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={!allFilled || quickAdd.isPending}
              className="px-5 py-2 text-sm font-medium text-white bg-blue-600 rounded-lg hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors flex items-center gap-2"
            >
              {quickAdd.isPending && (
                <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" />
              )}
              {quickAdd.isPending ? 'Adding...' : 'Add Supplier'}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}

function Field({ label, required, children }) {
  return (
    <div className="space-y-1.5">
      <label className="block text-sm font-medium text-gray-700">
        {label}
        {required && <span className="text-red-500 ml-0.5">*</span>}
      </label>
      {children}
    </div>
  )
}