import {isJsonContentType} from '../content-types.js';

/**
 * The content-type families and `resolveContentType` are shared with the TypeScript generator and live in
 * `../content-types.ts`; this module keeps the C# generator's import path and its short name for the JSON test.
 */
export {resolveContentType, type ContentDirection, type ContentTypeFamily, type ResolvedContentType} from '../content-types.js';

export const isJson = isJsonContentType;
