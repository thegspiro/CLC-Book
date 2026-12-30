/** The files that someone lets go of over the page, also those in folders. */

/** What a computer keeps beside the photos of a folder. Those are not to be told about. */
const isHidden = (name: string) => /^(\.|thumbs\.db$|desktop\.ini$)/i.test(name);

const fileIn = (entry: FileSystemFileEntry) =>
  new Promise<File[]>((resolve) => {
    // One that cannot be read any more is as one that was not there.
    entry.file(
      (file) => {
        resolve([file]);
      },
      () => {
        resolve([]);
      },
    );
  });

async function allIn(entry: FileSystemEntry): Promise<File[]> {
  if (isHidden(entry.name)) return [];
  if (entry.isFile) return fileIn(entry as FileSystemFileEntry);
  const reader = (entry as FileSystemDirectoryEntry).createReader();
  const found: FileSystemEntry[] = [];
  // It gives a hundred at a time, and none when it is done.
  for (;;) {
    const some = await new Promise<FileSystemEntry[]>((resolve) => {
      reader.readEntries(resolve, () => {
        resolve([]);
      });
    });
    if (some.length === 0) break;
    found.push(...some);
  }
  const byName = new Intl.Collator("en", { numeric: true }).compare;
  found.sort((a, b) => byName(a.name, b.name));
  const files: File[] = [];
  for (const one of found) files.push(...(await allIn(one)));
  return files;
}

/** To be called at once, as the browser forgets them when the event is over. */
export async function filesIn({ items, files }: DataTransfer): Promise<File[]> {
  const entries = [...items]
    .filter(({ kind }) => kind === "file")
    .map((item) => item.webkitGetAsEntry());
  if (entries.length === 0 || entries.includes(null)) return [...files];
  const all: File[] = [];
  for (const entry of entries) if (entry !== null) all.push(...(await allIn(entry)));
  return all;
}

export const hasFiles = (event: DragEvent) => event.dataTransfer?.types.includes("Files") ?? false;
