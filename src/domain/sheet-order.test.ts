import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SheetPurpose } from './plan-sheets.ts';
import { compareFloorNames, groupedPlanSets, groupedSheets, levelOrder, planSetOrder } from './sheet-order.ts';

const sheet = (page: number, purpose: SheetPurpose, floorRange: string | null, sheetNumber: string, title: string | null = null) =>
  ({ page, purpose, floorRange, sheetNumber, title });

test('building order is cellar, floors numerically, typical ranges, penthouse, roof, unknown', () => {
  const floors = ['ROOF LEVEL', '10TH FLOOR', 'Level 2', 'Typical Floor (3RD-6TH FLR)', 'CELLAR LVL', 'B2', '1ST FLOOR', 'GROUND FLOOR', 'PH', 'No level'];
  const sorted = floors.map((name) => ({ name })).sort(compareFloorNames).map(({ name }) => name);
  assert.deepEqual(sorted, ['B2', 'CELLAR LVL', 'GROUND FLOOR', '1ST FLOOR', 'Level 2', 'Typical Floor (3RD-6TH FLR)', '10TH FLOOR', 'PH', 'ROOF LEVEL', 'No level']);
  assert.equal(levelOrder('A-101.00'), levelOrder('unknown'));
  assert.equal(levelOrder('3RD TO 5TH FLR'), 3);
  assert.equal(levelOrder('SECOND FLOOR'), 2);
  assert.equal(levelOrder('TYPICAL 3-6 FLOOR'), 3);
  assert.equal(levelOrder('31ST STREET ARCHITECTURAL PLAN'), levelOrder('unknown'));
});

test('Bergen sheet grouping preserves page IDs, actual PDF page order and RCP distinction', () => {
  const sheets = [
    sheet(1, 'floor_plan', 'ROOF LEVEL', 'A-104'), sheet(2, 'section', null, 'A-301'),
    sheet(3, 'floor_plan', null, 'A-103', 'PROPOSED FLOOR PLAN - TYPICAL FLOOR (3RD-6TH FLR)'),
    sheet(4, 'floor_plan', '1ST FLOOR', 'A-101'), sheet(5, 'reflected_ceiling', 'CELLAR LVL', 'A-111'),
    sheet(6, 'floor_plan', 'CELLAR LEVEL', 'A-100'), sheet(7, 'floor_plan', '2ND FLOOR', 'A-102'),
    sheet(8, 'section', null, 'A-300'), sheet(9, 'unknown', null, 'A-090'),
  ];
  const original = structuredClone(sheets);
  assert.deepEqual(groupedSheets(sheets).map(({ group, items }) => [group, items.map(({ page }) => page)]),
    [['floor_plan', [6, 4, 7, 3, 1]], ['reflected_ceiling', [5]], ['section', [8, 2]], ['unknown', [9]]]);
  assert.deepEqual(sheets, original);
});

test('single-purpose plan sets sort by reviewed levels; mixed sets are not split or mistaken for floor plans', () => {
  const sets = [
    {id: 'roof', name: 'A-104.dwg', organization: planSetOrder([sheet(1, 'floor_plan', 'ROOF', 'A-104')])},
    {id: 'mixed', name: 'Arch set.pdf', organization: planSetOrder([sheet(1, 'floor_plan', 'CELLAR', 'A-100'), sheet(2, 'section', null, 'A-300')])},
    {id: 'cellar', name: 'A-100.dwg', organization: planSetOrder([sheet(1, 'floor_plan', 'CELLAR', 'A-100')])},
    {id: 'first', name: 'A-101.dwg', organization: planSetOrder([sheet(1, 'floor_plan', '1ST FLOOR', 'A-101')])},
    {id: 'rcp', name: 'A-111.dwg', organization: planSetOrder([sheet(1, 'reflected_ceiling', 'CELLAR', 'A-111')])},
  ];
  assert.deepEqual(groupedPlanSets(sets).map(({ group, items }) => [group, items.map(({ id }) => id)]),
    [['floor_plan', ['cellar', 'first', 'roof']], ['reflected_ceiling', ['rcp']], ['mixed', ['mixed']]]);
  assert.equal(planSetOrder([]).group, 'unknown');
});
