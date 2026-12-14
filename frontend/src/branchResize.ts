export type BranchBounds = { left: number; top: number; right: number; bottom: number };

export function resizeBranchCorner(bounds: BranchBounds, corner: string, dx: number, dy: number, width: number, height: number): BranchBounds {
  const minWidth = Math.min(280, Math.max(0, width - 16));
  const minHeight = Math.min(220, Math.max(0, height - 16));
  return {
    left: corner.includes('w') ? Math.max(0, Math.min(bounds.right - minWidth, bounds.left + dx)) : bounds.left,
    right: corner.includes('e') ? Math.min(width, Math.max(bounds.left + minWidth, bounds.right + dx)) : bounds.right,
    top: corner.includes('n') ? Math.max(0, Math.min(bounds.bottom - minHeight, bounds.top + dy)) : bounds.top,
    bottom: corner.includes('s') ? Math.min(height, Math.max(bounds.top + minHeight, bounds.bottom + dy)) : bounds.bottom,
  };
}

export function expandBranchToPointer(bounds: BranchBounds, x: number, y: number, width: number, height: number): BranchBounds {
  return {
    left: x < bounds.left ? Math.max(0, x) : bounds.left,
    top: y < bounds.top ? Math.max(0, y) : bounds.top,
    right: x > bounds.right ? Math.min(width, x) : bounds.right,
    bottom: y > bounds.bottom ? Math.min(height, y) : bounds.bottom,
  };
}
