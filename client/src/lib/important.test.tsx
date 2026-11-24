import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { imp } from './important';

describe('imp (inline !important)', () => {
  it('sets the properties with the important priority, camelCase turned into CSS names', () => {
    const { getByTestId } = render(<a data-testid="a" ref={imp({ color: '#ff0000', backgroundColor: 'black', padding: '12px 0 0 0' })} />);
    const s = getByTestId('a').style;
    expect(s.getPropertyValue('color')).toBe('rgb(255, 0, 0)');
    expect(s.getPropertyPriority('color')).toBe('important');
    expect(s.getPropertyValue('background-color')).toBe('black');
    expect(s.getPropertyPriority('background-color')).toBe('important');
    expect(s.getPropertyPriority('padding')).toBe('important');
  });
  it('is applied again after a re-render and ignores undefined values', () => {
    const el = (c: string) => <b data-testid="b" ref={imp({ color: c, margin: undefined })} />;
    const { getByTestId, rerender } = render(el('red'));
    rerender(el('blue'));
    expect(getByTestId('b').style.getPropertyValue('color')).toBe('blue');
    expect(getByTestId('b').style.getPropertyValue('margin')).toBe('');
  });
});
