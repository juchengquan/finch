'use client';

import * as React from 'react';
import { Field as FieldPrimitive } from '@base-ui/react/field';

import { cn } from '@/lib/utils';

// Shared label typography/layout. Exported so labels that stand alone (no
// Base UI Field ancestor) can use a plain native <label> with the same look.
const labelClassName =
  'flex items-center gap-2 text-sm leading-none font-medium select-none group-data-[disabled=true]:pointer-events-none group-data-[disabled=true]:opacity-50 peer-disabled:cursor-not-allowed peer-disabled:opacity-50';

// Base UI has no standalone Label: Field.Label reads its field context from
// Field.Root, so consumers wrap each label + control pair in <Field>.
function Field(props: React.ComponentProps<typeof FieldPrimitive.Root>) {
  return <FieldPrimitive.Root data-slot="field" {...props} />;
}

type LabelProps = Omit<React.ComponentProps<'label'>, 'className'> & {
  className?: string;
};

function Label({ className, htmlFor, ...props }: LabelProps) {
  const classes = cn(labelClassName, className);

  // Without an htmlFor, Field.Label would use the field provider's generated
  // control id for `for` (and generate an id for itself), pointing at nothing
  // when the sibling control isn't a Base UI field control. Render a plain
  // native label instead — no `for`, no generated id. Field.Control isn't used
  // in this app; a control that wants association gets an explicit htmlFor.
  if (htmlFor === undefined) {
    return <label data-slot="label" className={classes} {...props} />;
  }

  return (
    <FieldPrimitive.Label
      data-slot="label"
      className={classes}
      htmlFor={htmlFor}
      {...props}
    />
  );
}

export { Field, Label, labelClassName };
