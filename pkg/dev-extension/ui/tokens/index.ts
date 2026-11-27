// Single source of truth for the Dev UI design tokens.
// Re-exports the spacing scale and ensures tokens.css is loaded wherever ui/ is imported.
import '../../design/tokens.css';
// The one syntax palette, per theme, for every place code is colored.
import '../../design/code-tokens.css';

export { SPACE, spaceVar } from '../../design/tokens';

export const TONES = ['default', 'secondary', 'muted', 'accent', 'done', 'working', 'attention', 'asking', 'waiting', 'error'] as const;
export type UiTone = typeof TONES[number];

export const SIZES = ['xs', 'sm', 'md', 'lg'] as const;
export type UiSize = typeof SIZES[number];
