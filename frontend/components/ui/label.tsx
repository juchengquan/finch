'use client';

import * as React from 'react';
import { Field as FieldPrimitive } from '@base-ui/react/field';

import { cn } from '@/lib/utils';

// Shared label typography/layout. Exported so labels that stand alone (no
// Base UI Field ancestor) can use a plain native <label> with the same look.
const labelClassName =
  'flex items-center gap-2 text-sm leading-none font-medium select-none group-data-[disabled=true]:pointer-events-none group-data-[disabled=true]:opacity-50 peer-disabled:cursor-not-allowed peer-disabled:opacity-50';

// Tracks whether a Label sits inside our Field wrapper. Base UI's Field.Label
// reads Field.Root's context, so it must not render outside a Field; this flag
// lets Label pick Field.Label inside a Field and the plain fallback outside
// without reaching into Base UI's internal FieldRootContext.
const FieldContext = React.createContext(false);

// Base UI has no standalone Label: Field.Label reads its field context from
// Field.Root, so consumers wrap each label + control pair in <Field>.
function Field(props: React.ComponentProps<typeof FieldPrimitive.Root>) {
  return (
    <FieldContext.Provider value={true}>
      <FieldPrimitive.Root data-slot="field" {...props} />
    </FieldContext.Provider>
  );
}

type LabelProps = Omit<React.ComponentProps<'label'>, 'className'> & {
  className?: string;
};

function Label({ className, htmlFor, ...props }: LabelProps) {
  const classes = cn(labelClassName, className);
  const inField = React.useContext(FieldContext);

  // Inside a Field, render Base UI's Field.Label even without an explicit
  // htmlFor: it registers the label with the field's labelable context, which
  // is how Base UI controls without a native labelable element (Select's
  // trigger, Switch) take their accessible name from it. Field.Label binds
  // `for` to the field provider's generated control id; when no Base UI
  // control registers one the `for` points at nothing, which is harmless.
  //
  // Outside a Field always render a plain native <label>: Field.Label reads
  // Field.Root's context and throws (Base UI error #28) without it. With
  // htmlFor the native label wires itself; without it there is no generated
  // id and no dangling `for`.
  if (inField) {
    // Only pass htmlFor when set: an explicit `htmlFor: undefined` would
    // overwrite Field.Label's computed `for` in Base UI's prop merge.
    return (
      <FieldPrimitive.Label
        data-slot="label"
        className={classes}
        {...(htmlFor !== undefined ? { htmlFor } : {})}
        {...props}
      />
    );
  }

  return <label data-slot="label" className={classes} htmlFor={htmlFor} {...props} />;
}

export { Field, Label, labelClassName };
