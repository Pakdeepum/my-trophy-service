import { modelPartOrder, type ModelPartRole } from '@app/contracts';
import type { Manifold, ManifoldToplevel } from 'manifold-3d';
import type { WasmScope } from '../manifold/wasm-scope.js';

/**
 * A part with every role it prints. `role` is the first of `members` in
 * `modelPartOrder`.
 */
export interface MemberPart {
  role: ModelPartRole;
  members: ModelPartRole[];
  solid: Manifold;
}

/**
 * Position of a role in `modelPartOrder`.
 */
function OrderOf(role: ModelPartRole): number {
  return modelPartOrder.indexOf(role);
}

/**
 * Merge parts printed with the same filament into one part (one 3MF object,
 * one STL). The parts are disjoint, so their solids are composed, not
 * unioned. Parts come out in `modelPartOrder`; a merged part takes the first
 * role of its members. A merged solid is new and tracked by `scope`; a part
 * alone keeps its solid.
 */
export function MergePartsByFilament(
  wasm: ManifoldToplevel,
  scope: WasmScope,
  parts: MemberPart[],
  FilamentOf: (role: ModelPartRole) => string,
): MemberPart[] {
  const sorted = [...parts].sort((a, b) => OrderOf(a.role) - OrderOf(b.role));
  const groups = new Map<string, MemberPart[]>();

  for (const part of sorted) {
    const key = FilamentOf(part.role);
    const group = groups.get(key);

    if (group) {
      group.push(part);
    } else {
      groups.set(key, [part]);
    }
  }

  return [...groups.values()].map((group) => {
    const members = group
      .flatMap((part) => part.members)
      .sort((a, b) => OrderOf(a) - OrderOf(b));

    if (group.length === 1) {
      return { ...group[0], members };
    }

    return {
      role: members[0],
      members,
      solid: scope.Track(
        wasm.Manifold.compose(group.map((part) => part.solid)),
      ),
    };
  });
}
