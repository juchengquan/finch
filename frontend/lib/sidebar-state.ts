// Whether the desktop sidebar is collapsed, remembered on this device (like the
// theme and the language, never in the ledger). The state lives in two places:
// localStorage, and an attribute on <html> that the CSS reads (the
// `sidebar-collapsed:` variant in globals.css). The attribute is set by a script
// before the first paint, as next-themes sets the theme's class, because the
// server renders the sidebar open and React only corrects that after painting.

export const SIDEBAR_STORAGE_KEY = 'finch.sidebar';
export const SIDEBAR_ATTRIBUTE = 'data-sidebar';
export const SIDEBAR_COLLAPSED = 'collapsed';

/** Runs in app/layout.tsx, ahead of the page. */
export const SIDEBAR_SCRIPT = `try{if(localStorage.getItem('${SIDEBAR_STORAGE_KEY}')==='${SIDEBAR_COLLAPSED}')document.documentElement.setAttribute('${SIDEBAR_ATTRIBUTE}','${SIDEBAR_COLLAPSED}')}catch(e){}`;
