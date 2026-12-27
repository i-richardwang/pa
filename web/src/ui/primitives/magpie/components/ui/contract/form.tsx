import { Form } from '@base-ui/react/form'
import { dequal } from 'dequal'
import { use, useLayoutEffect, useRef, useState } from 'react'

import { DialogDrafts } from './dialog'
import { useExplain } from './explain'
import { useToast } from './toast'

// How a form saves, in every style. What is typed into it is a draft (useDraft) until its one
// Save, in the form's footer: a PageForm's own on a page, a DialogFormFooter in a dialog. Save
// can be pressed once the draft differs from what was last saved and every required field is
// filled; while it saves it shows the work under way, a toast confirms the save, and a failure
// is said beside it. A dialog holding a DialogForm refuses a press outside, so its drafts are
// not lost to a stray press. How the footer is drawn and where it stands are the style's.

/** What a form's footer reads of its draft (useDraft gives it whole). */
export interface DraftState {
  /**
   * Save may be pressed: the draft has changed (or the form creates something, new until it is
   * saved), every required field is filled, nothing is under way, and no action that `leave`
   * followed holds the form.
   */
  ready: boolean
  /** The draft differs from what was last saved. */
  changed: boolean
  /** The save is under way. */
  saving: boolean
  /** Why the last action failed, in the app's words, or `null`. */
  error: string | null
  /** Puts the draft back to what was last saved. */
  reset: () => void
}

/**
 * A form on a page, closed by its footer's one Save (`Labels.save`), which submits it: Base
 * UI's form, which checks every field as it is submitted and, where one is wrong, focuses it
 * and calls nothing.
 */
export interface PageFormProps {
  /** The draft the form edits: its footer's Save is pressable while it is `ready`, and shows `saving`, and `error` beside it. */
  form: DraftState
  /** Called as it is submitted, its fields all found right: the time to `save` the draft. */
  onSubmit: (event: React.FormEvent<HTMLFormElement>) => void
  /** Its Sections. */
  children: React.ReactNode
}

/** A PageForm while its values are first read, hidden from assistive technology: its Sections held, and no footer. */
export interface PageFormSkeletonProps {
  children: React.ReactNode
}

/**
 * A dialog's form: its DialogBody and its DialogFormFooter, submitted as a PageForm is. While
 * it is in a dialog, the dialog refuses a press outside, as under `disablePointerDismissal`.
 */
export interface DialogFormProps {
  onSubmit: (event: React.FormEvent<HTMLFormElement>) => void
  children: React.ReactNode
}

/** A DialogForm's foot, under its body: the one Save, which submits it. */
export interface DialogFormFooterProps {
  form: DraftState
  /** Save's words, where it is not Save (`Labels.save`): "Add", "Approve". */
  children?: React.ReactNode | undefined
}

/**
 * What a style's Save button takes besides its look: it submits the form, shows its work while
 * the save is under way (`loading`), and is disabled until the draft is ready.
 */
export const saveButtonProps = (form: DraftState) => ({
  type: 'submit' as const,
  loading: form.saving,
  disabled: !form.saving && !form.ready,
})

/**
 * Why the draft's last action failed (`form.error`), beside a style's Save, read out as it
 * appears; nothing while none has. Where it stands and how it looks are the style's.
 */
export function SaveFailure({ form, className }: { form: DraftState; className: string }) {
  return form.error ? (
    <span role="alert" className={className}>
      {form.error}
    </span>
  ) : null
}

/** What a draft holds of one record: its values as last saved, as typed, and what is under way. */
interface Held<D, K> {
  /** The record the draft is of, as its caller names it (`key`). */
  key: React.Key | undefined
  /** Stands for this draft of it: an action run on an earlier one changes nothing here. */
  session: object
  saved: D
  draft: D
  pending: 'save' | K | null
  error: string | null
  /** A save has succeeded: what a form that `creates` something is for exists. */
  created: boolean
  /** An action has succeeded and `leave` has followed it: nothing more until the draft changes. */
  left: boolean
}

const start = <D, K>(key: React.Key | undefined, initial: D): Held<D, K> => ({
  key,
  session: {},
  saved: initial,
  draft: initial,
  pending: null,
  error: null,
  created: false,
  left: false,
})

/**
 * A form's typed values as a draft of one record, and the one save of them. `key` names the
 * record (its id), as React's `key` names what is drawn: given another, the draft starts again
 * from `initial`, as last saved, with nothing under way; `initial` is read only then, so values
 * read again for the same record leave what is typed alone. `ready` says Save may be pressed:
 * the draft differs from what was last saved (or the form `creates` something, which is new
 * until it is saved), `filled` finds every required field filled, and nothing is under way. A
 * successful save records the submitted draft and shows the `done` toast. Later edits stay in
 * the draft. The optional `leave` follows a successful action, closing the dialog; the form
 * admits nothing more, Save not ready, until the draft next changes (or `key` names another
 * record), so nothing runs twice while the dialog closes, and a draft held beyond its dialog
 * can be saved again once it is edited. A failed action reports `error` in the app's words
 * (`explain`) or uses `failed`. Other actions (a delete) go through `run` and share the same
 * pending state. Until the active action finishes, further submissions are ignored and the
 * draft remains editable. An action run on a record's draft changes nothing of another's.
 */
export function useDraft<D, K extends string = never>(
  initial: D,
  options: {
    key?: React.Key | undefined
    filled?: ((draft: D) => boolean) | undefined
    creates?: boolean | undefined
  } = {},
) {
  const { key } = options
  const [held, setHeld] = useState(() => start<D, K>(key, initial))
  if (!Object.is(held.key, key)) setHeld(start(key, initial))
  const { session, saved, draft, pending, error } = held
  /**
   * The draft whose action holds the form, which admits one at a time: until the action ends,
   * or, where `leave` followed it, until the draft changes.
   */
  const hold = useRef<{ session: object; left: boolean } | null>(null)
  const toast = useToast()
  const explain = useExplain()
  const changed = !dequal(draft, saved)
  const filled = options.filled ? options.filled(draft) : true

  /** Changes this draft, if it is still the one held. */
  const update = (change: Partial<Held<D, K>>) =>
    setHeld((current) => (current.session === session ? { ...current, ...change } : current))

  /**
   * Sets the draft, or, given a function, changes it; the last failure is cleared, and a form
   * held since an action left is let go.
   */
  const set = (next: D | ((draft: D) => D)) => {
    if (hold.current?.left) hold.current = null
    setHeld((current) => ({
      ...current,
      error: null,
      left: false,
      draft: next instanceof Function ? next(current.draft) : next,
    }))
  }
  /** Changes some of a record draft's values. */
  const patch = (values: Partial<D>) => set((current) => ({ ...current, ...values }))

  /**
   * Runs one of the form's actions, `kind` under way while it does. On failure `error` says
   * why, and the form lets go for the next; on success, too, unless `leave` follows, when the
   * form is held until the draft changes.
   */
  const run = async (kind: 'save' | K, action: () => Promise<unknown>, failed: string, leave?: () => void) => {
    if (hold.current?.session === session) return
    const own = { session, left: false }
    hold.current = own
    update({ error: null, pending: kind })
    try {
      await action()
    } catch (cause) {
      if (hold.current === own) hold.current = null
      update({ pending: null, error: explain(cause) ?? failed })
      return
    }
    if (!leave) {
      if (hold.current === own) hold.current = null
      update({ pending: null })
      return
    }
    own.left = true
    update({ pending: null, left: true })
    leave()
  }

  const save = (
    action: (draft: D) => Promise<unknown>,
    says: { done: string; failed: string; leave?: (() => void) | undefined },
  ) =>
    run(
      'save',
      async () => {
        await action(draft)
        update({ saved: draft, created: true })
        toast({ title: says.done })
      },
      says.failed,
      says.leave,
    )

  return {
    draft,
    set,
    patch,
    ready: (changed || (options.creates === true && !held.created)) && filled && pending === null && !held.left,
    changed,
    pending,
    saving: pending === 'save',
    error,
    save,
    run,
    reset: () => set(saved),
  }
}

/**
 * A style's DialogForm is made of this: Base UI's form, telling the dialog round it, for as
 * long as it is there, that it holds drafts.
 */
export function DialogFormRoot(props: DialogFormProps & { className: string }) {
  const { onSubmit, className, children } = props
  const onHeld = use(DialogDrafts)
  useLayoutEffect(() => {
    onHeld?.(true)
    return () => onHeld?.(false)
  }, [onHeld])
  return (
    <Form onSubmit={onSubmit} className={className}>
      {children}
    </Form>
  )
}

declare module './components' {
  interface Contract {
    DialogForm: DialogFormProps
    DialogFormFooter: DialogFormFooterProps
    PageForm: PageFormProps
    PageFormSkeleton: PageFormSkeletonProps
  }
}
