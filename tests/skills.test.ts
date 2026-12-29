import { expect, test } from 'vitest';
import { normaliseSkill } from '../server/scoring/skills';

test('treats common variants as one skill', () => {
  expect(normaliseSkill(' JS ')).toBe(normaliseSkill('JavaScript'));
});

test('keeps different skills apart', () => {
  expect(normaliseSkill('Java')).not.toBe(normaliseSkill('JavaScript'));
});
