/** How many files a list draws at first, and each time more are asked for. */
export const FILE_PAGE = 200;

/** The row under a long list that draws the next part of it. */
export function ShowMore({ hidden, onClick }: { hidden: number; onClick: () => void }) {
  if (hidden <= 0) return null;
  return (
    <button className="w-full cursor-pointer border-t border-cg-line px-3.5 py-2.5 text-left text-small text-cg-accent hover:bg-cg-sidebar" type="button" onClick={onClick}>
      Show more ({hidden} hidden)
    </button>
  );
}
