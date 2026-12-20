import unittest

from scripts.cloud_autopilot.agent_registry import (
    AGENT_ROLES, COORDINATOR, ROLE_BY_ID, validate_registry,
)


class AgentRegistryTests(unittest.TestCase):
    def test_registry_has_twenty_specialists_and_one_coordinator(self):
        self.assertEqual(len(AGENT_ROLES), 20)
        self.assertEqual(COORDINATOR.id, "coordinator")

    def test_specialist_ids_are_unique_and_indexed(self):
        self.assertEqual(len(ROLE_BY_ID), len(AGENT_ROLES))
        self.assertEqual(set(ROLE_BY_ID), {role.id for role in AGENT_ROLES})

    def test_every_agent_has_scope_and_acceptance_criteria(self):
        for role in AGENT_ROLES:
            with self.subTest(agent=role.id):
                self.assertTrue(role.mission.strip())
                self.assertTrue(role.owns)
                self.assertTrue(role.acceptance)

    def test_registry_validation_passes(self):
        self.assertEqual(validate_registry(), [])

    def test_high_risk_roles_have_independent_review_boundaries(self):
        self.assertIn("security", ROLE_BY_ID["exchange_readonly"].must_coordinate_with)
        self.assertIn("qa", ROLE_BY_ID["backtesting"].must_coordinate_with)
        self.assertIn("integration", ROLE_BY_ID["architecture"].must_coordinate_with)


if __name__ == "__main__":
    unittest.main()
