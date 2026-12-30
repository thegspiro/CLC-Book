import { useDownload } from "./useDownload";

interface Props {
  /** Of the file, under /api. */
  path: string;
  children: string;
  /** What is said of a code. */
  message: (code: string) => string;
}

/** A file that is made as it is asked for. It is said here why there is none, if so. */
export function Download({ path, children, message }: Props) {
  const { why, look, forget, link } = useDownload(path);
  return (
    <>
      {link(children, () => {
        forget();
        look();
      })}
      {why !== null && <p role="alert">{`It was not downloaded. ${message(why)}`}</p>}
    </>
  );
}
