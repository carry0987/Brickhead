import { describe, expect, test } from 'vitest';
import { findRevivingAlly } from '../src/engine/player/reviveProximity';
import { PLAYER_REVIVE_TUNING } from '../src/engine/tuning/playerTuning';
import type { PlayerEntity } from '../src/types/game';

function player(id: 'P1' | 'P2', x: number, isDowned: boolean): PlayerEntity {
    return { id, x, y: 100, isDowned } as PlayerEntity;
}

describe('co-op revive proximity', () => {
    test('returns undefined when the ally is at or outside the revive radius', () => {
        const downed = player('P1', 100, true);
        const ally = player('P2', 100 + PLAYER_REVIVE_TUNING.coopDistance, false);
        expect(findRevivingAlly(downed, [downed, ally])).toBeUndefined();
    });

    test('finds an active ally inside the revive radius', () => {
        const downed = player('P2', 100, true);
        const ally = player('P1', 100 + PLAYER_REVIVE_TUNING.coopDistance - 1, false);
        expect(findRevivingAlly(downed, [downed, ally])).toBe(ally);
    });

    test('does not activate for a downed ally', () => {
        const downed = player('P1', 100, true);
        const ally = player('P2', 120, true);
        expect(findRevivingAlly(downed, [downed, ally])).toBeUndefined();
    });
});
