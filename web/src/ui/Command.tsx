/**
 * Something to type on the server. Breaks between words only, since browsers would also break
 * after the dashes of an option such as --tail.
 */
export function Command({ children }: { children: string }) {
  const words = children.split(/(?<= )/);
  return (
    <code className="command">
      {words.map((word, index) => (
        <span key={index}>{word}</span>
      ))}
    </code>
  );
}
