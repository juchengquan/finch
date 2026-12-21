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

type LabelProps = Omit<React.ComponentProps<typeof FieldPrimitive.Label>, 'className'> & {
  className?: string;
};

function Label({ className, ...props }: LabelProps) {
  return (
    <FieldPrimitive.Label
      data-slot="label"
      className={cn(labelClassName, className)}
      {...props}
    />
  );
}

export { Field, Label, labelClassName };
