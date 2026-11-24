/** The row colour the customer marks a row with (HighlightColor 0..3): the tone the grid tints the row with, and the colour name the "Action" column filter matches. */
export type RowTone = 'black' | 'red' | 'yellow' | 'green';

export const highlightTone = (color: number): RowTone | undefined => (color === 0 ? 'black' : color === 1 ? 'red' : color === 2 ? 'yellow' : color === 3 ? 'green' : undefined);

/** The text the "Action" column filter matches (`HighlightColor == 0 ? "black" : ... : "green"`). */
export const highlightName = (color: number): string => (color === 0 ? 'black' : color === 1 ? 'red' : color === 2 ? 'yellow' : 'green');
