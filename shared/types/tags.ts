// shared/types/tags.ts — a tag as the server projects it, and the inputs that make or
// change one.

export interface Tag {
  id: string;
  ledgerId: string;
  name: string;
  color: string | null;
}

export interface TagPatch {
  name?: string;
  color?: string | null;
}
