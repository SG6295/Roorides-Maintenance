import { useState, Fragment } from 'react'
import {
  Combobox,
  ComboboxInput,
  ComboboxOptions,
  ComboboxOption,
  Transition,
} from '@headlessui/react'
import { CheckIcon } from '@heroicons/react/20/solid'

function classNames(...classes) {
  return classes.filter(Boolean).join(' ')
}

/**
 * A searchable select — shows no options until the user starts typing,
 * then filters as they type. Matches the visual style of CustomSelect.
 *
 * options: array of { value, label } objects. Two optional per-option fields:
 *   disabled — the row is shown but greyed and cannot be picked (Headless UI also
 *              skips it in keyboard nav and marks it aria-disabled). Use it to say
 *              "this exists but is not available" rather than dropping the row,
 *              which reads as "no such thing" — see MAIN-67.
 *   badge    — short muted text on the right saying why, e.g. "Inactive".
 *   searchText — extra text the search also matches but the row does not show, e.g. a
 *              job card's issue descriptions (MAIN-112).
 *   leading  — a small element drawn before the label, e.g. a part's picture (MAIN-177).
 * All are ignored when absent, so callers that pass plain { value, label } are
 * unaffected.
 * showAllOnFocus: open the full list on click/focus (empty input = all options visible)
 * pinnedOption: { value, label } — always rendered first, never filtered out
 * onChange(value, query) — query is what was typed when the option was picked
 * compact: the smaller size CustomSelect's `compact` uses, for table rows
 */
export default function SearchableSelect({
  label,
  value,
  onChange,
  options = [],
  error,
  placeholder = 'Type to search...',
  disabled = false,
  showAllOnFocus = false,
  pinnedOption = null,
  compact = false,
}) {
  const [query, setQuery] = useState('')

  const filtered =
    query === ''
      ? (showAllOnFocus ? options : [])
      : options.filter((opt) =>
          `${opt.label} ${opt.searchText ?? ''}`.toLowerCase().includes(query.toLowerCase())
        )

  const displayValue = (val) => {
    if (!val) return ''
    const found = options.find((o) => o.value === val)
    return found ? found.label : val
  }

  // The typed text goes along too, so a pinned "add new" option can prefill it.
  const handleChange = (val) => {
    onChange(val, query)
    setQuery('')
  }

  return (
    <Combobox value={value} onChange={handleChange} disabled={disabled} immediate={showAllOnFocus}>
      {label && (
        <Combobox.Label className="block text-sm font-medium text-gray-700 mb-2">
          {label}
        </Combobox.Label>
      )}
      <div className="relative mt-1">
        <ComboboxInput
          className={classNames(
            'relative w-full cursor-default rounded-lg text-left border shadow-sm focus:outline-none focus:ring-2',
            compact ? 'py-1.5 px-2 text-xs' : 'sm:text-sm py-2.5 pl-4 pr-10',
            disabled
              ? 'bg-gray-50 text-gray-500 cursor-not-allowed'
              : 'bg-white',
            error
              ? 'border-red-300 focus:ring-red-500'
              : 'border-gray-300 focus:ring-blue-500'
          )}
          displayValue={displayValue}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={placeholder}
          autoComplete="off"
        />

        {error && (
          <p className="mt-1 text-sm text-red-600">{error.message}</p>
        )}

        <Transition
          as={Fragment}
          {...(showAllOnFocus ? {} : { show: query.length > 0 })}
          leave="transition ease-in duration-100"
          leaveFrom="opacity-100"
          leaveTo="opacity-0"
        >
          <ComboboxOptions anchor="bottom start" className="z-50 max-h-60 w-max min-w-[var(--input-width)] max-w-[24rem] overflow-auto rounded-md bg-white py-1 text-base shadow-lg ring-1 ring-black ring-opacity-5 focus:outline-none sm:text-sm">
            {pinnedOption && (
              <ComboboxOption
                value={pinnedOption.value}
                className={({ active }) =>
                  classNames(
                    'relative cursor-default select-none py-2 pl-3 pr-3 border-b border-gray-100',
                    active ? 'bg-blue-50' : ''
                  )
                }
              >
                <span className="font-medium text-blue-600">{pinnedOption.label}</span>
              </ComboboxOption>
            )}
            {filtered.length === 0 && !pinnedOption && (
              <div className="relative cursor-default select-none py-2 px-4 text-gray-500">
                {query ? `No results for "${query}"` : 'No options available'}
              </div>
            )}
            {filtered.map((opt) => (
              <ComboboxOption
                key={opt.value}
                value={opt.value}
                disabled={opt.disabled}
                className={({ active, disabled }) =>
                  classNames(
                    disabled
                      ? 'text-gray-400 cursor-not-allowed'
                      : classNames(
                          active ? 'bg-blue-600 text-white' : 'text-gray-900',
                          'cursor-default'
                        ),
                    'relative select-none py-2 pl-3 pr-9'
                  )
                }
              >
                {({ selected, active, disabled }) => (
                  <>
                    <span className="flex items-center gap-2">
                      {opt.leading && <span className="shrink-0">{opt.leading}</span>}
                      <span
                        className={classNames(
                          selected ? 'font-semibold' : 'font-normal',
                          'min-w-0 truncate'
                        )}
                      >
                        {opt.label}
                      </span>
                      {opt.badge && (
                        <span
                          className={classNames(
                            'shrink-0 text-xs italic',
                            disabled
                              ? 'text-gray-400'
                              : active
                                ? 'text-blue-100'
                                : 'text-gray-500'
                          )}
                        >
                          {opt.badge}
                        </span>
                      )}
                    </span>
                    {selected && (
                      <span
                        className={classNames(
                          active ? 'text-white' : 'text-blue-600',
                          'absolute inset-y-0 right-0 flex items-center pr-4'
                        )}
                      >
                        <CheckIcon className="h-5 w-5" aria-hidden="true" />
                      </span>
                    )}
                  </>
                )}
              </ComboboxOption>
            ))}
          </ComboboxOptions>
        </Transition>
      </div>
    </Combobox>
  )
}
