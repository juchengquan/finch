// Motion rules shared by every popup.
//
// On a phone, a popup closes with no exit animation. The page's scroll lock is
// released as it unmounts, and an exit animation running under the fading
// backdrop made the page flash bright (seen first on the search palette, then
// on the add-transaction sheet). Wide screens have the room and keep theirs.
export const MOBILE_INSTANT_CLOSE = 'max-md:state-closed:duration-0';
