/** Map of file name to generated content. */
export type GeneratedFiles = Map<string, string>;

/** One generated file, with what it holds, worded for a message, and what renames it when nothing fixed names it. */
export interface GeneratedFile {
  name: string;
  content: string;
  /** What the file holds: "the types file", "the client of the tag 'Pets'". */
  source: string;
  /** The config hook or option that renames the file ("the `tagName` hook"), absent for a file of a fixed name. */
  renamedBy?: string;
}

/**
 * The files of one run. Every generated file of both languages is added here, so this is the one check that no file
 * overwrites another: names are compared ignoring case, since on a case-insensitive file system (Windows, macOS)
 * `PetStoreClient.cs` and `PetstoreClient.cs` are one file.
 */
export interface GeneratedFileSet {
  /** Adds a file. Throws, naming both sources and what renames them, when an earlier file has its name ignoring case. */
  add: (file: GeneratedFile) => void;
  /** The files added so far, by name. */
  readonly files: GeneratedFiles;
}

export const createGeneratedFileSet = (): GeneratedFileSet => {
  const files: GeneratedFiles = new Map();
  const byFoldedName = new Map<string, GeneratedFile>();
  return {
    files,
    add: (file) => {
      const key = file.name.toLowerCase();
      const earlier = byFoldedName.get(key);
      if (earlier) throw fileCollisionError(earlier, file);
      byFoldedName.set(key, file);
      files.set(file.name, file.content);
    },
  };
};

/** The file of a tag's client, renamed by the `tagName` hook. */
export const tagClientFile = (tag: string, name: string, content: string): GeneratedFile => ({
  name,
  content,
  source: `the client of the tag '${tag}'`,
  renamedBy: 'the `tagName` hook',
});

const fileCollisionError = (earlier: GeneratedFile, later: GeneratedFile): Error => {
  const where =
    earlier.name === later.name
      ? `are both written to the file '${later.name}'`
      : `are written to the files '${earlier.name}' and '${later.name}', one file on a case-insensitive file system`;
  return new Error(`${capitalise(earlier.source)} and ${later.source} ${where}, so one would overwrite the other. ${remedy(earlier, later)}`);
};

/** How to rename one of two colliding files: through the hook or option of each that has one. */
const remedy = (earlier: GeneratedFile, later: GeneratedFile): string => {
  const renameable = [earlier, later].filter((file) => file.renamedBy !== undefined);
  if (renameable.length === 0) return 'This is an OpenCodegen bug.';
  if (renameable.length === 2 && earlier.renamedBy === later.renamedBy) return `Rename one of them with ${earlier.renamedBy} in the config.`;
  const each = renameable.map((file) => `${file.source} with ${file.renamedBy}`);
  return each.length === 1 ? `Rename ${each[0]} in the config.` : `Rename ${each.join(', or ')}, in the config.`;
};

const capitalise = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);
