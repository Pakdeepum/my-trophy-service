import type { WasmScope } from '@app/common';
import { modelPartOrder, type ModelPartRole } from '@app/contracts';
import type { Manifold, ManifoldToplevel } from 'manifold-3d';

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
 * Compose parts that share a role into one (the landmark models are a
 * second `buildings` claim). The parts are disjoint, so their solids are
 * composed. The first part of a role keeps its place; a composed solid is
 * new and tracked by `scope`.
 */
export function CombineSameRole<
  T extends { role: ModelPartRole; solid: Manifold },
>(wasm: ManifoldToplevel, scope: WasmScope, parts: T[]): T[] {
  const byRole = new Map<ModelPartRole, T[]>();

  for (const part of parts) {
    byRole.set(part.role, [...(byRole.get(part.role) ?? []), part]);
  }

  return [...byRole.values()].map((group) =>
    group.length === 1
      ? group[0]
      : {
          ...group[0],
          solid: scope.Track(
            wasm.Manifold.compose(group.map((part) => part.solid)),
          ),
        },
  );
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
