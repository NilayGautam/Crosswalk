/**
 * True only in the offline build of the page, which holds no AI and no account.
 * The offline build stages its own copy of this file with the value true and
 * rewrites each importer to a constant of its own (scripts/build-offline.mjs),
 * so the branches this guards, and the words in them, are left out of that
 * page. In the hosted app it is false and nothing is left out.
 */
export const OFFLINE = false;
