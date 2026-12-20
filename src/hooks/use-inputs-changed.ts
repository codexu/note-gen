import { useState, type DependencyList } from 'react'

/** Reset local drafts before rendering children. Only pass stable inputs and
 * only update state owned by the calling component in the guarded branch. */
export function useInputsChanged(inputs: DependencyList, includeMount = false) {
  const [previous, setPrevious] = useState<DependencyList | null>(includeMount ? null : inputs)
  const changed = previous === null || inputs.length !== previous.length
    || inputs.some((input, index) => !Object.is(input, previous[index]))
  if (changed) setPrevious(inputs)
  return changed
}
