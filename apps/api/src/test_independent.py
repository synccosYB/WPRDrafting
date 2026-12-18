import unittest
from types import SimpleNamespace
from independent import LIMIT, TRADES, discrepancy, study


class IndependentTests(unittest.TestCase):
    def test_displayed_dimension_over_limit(self):
        label = SimpleNamespace(dxftype=lambda: 'MTEXT', plain_text=lambda: "4'-9\"")
        dimension = SimpleNamespace(virtual_entities=lambda: [label], get_measurement=lambda: 56.5)
        self.assertEqual(LIMIT, 2)
        self.assertAlmostEqual(discrepancy(dimension), 12.7)

    def test_all_trades_follow_translation(self):
        self.assertEqual(set(TRADES), set('PMSE'))
        for trade in TRADES:
            def run(dx):
                rooms = [('LIVING', (dx, 0)), ('BATH', (dx+30, 20))]
                return study(trade, rooms, [(dx+25, 10), (dx+30, 20)])
            paths, nodes = run(0)
            self.assertTrue(paths[0])
            self.assertEqual(run(100)[1], [((x+100,y), label) for (x,y), label in nodes])

    def test_missing_groups_block(self):
        for trade in TRADES:
            with self.assertRaises(ValueError):
                study(trade, [('LIVING', (0, 0))], [])
