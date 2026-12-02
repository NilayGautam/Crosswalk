/**
 * True in the offline build of the page, which holds no AI and no account.
 * The bundler replaces the variable with its value, so every branch that
 * tests it is left out of the page it does not belong to.
 */
export const OFFLINE = process.env.NEXT_PUBLIC_CROSSWALK_OFFLINE === "1";
