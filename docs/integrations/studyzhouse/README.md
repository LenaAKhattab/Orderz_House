# StudyzHouse integration

| Document | Content |
|---|---|
| [READINESS_STATE_MODEL.md](READINESS_STATE_MODEL.md) | States, next actions, controls, support and sync operations |
| [LEGACY_DEPENDENCY_REPLACEMENT_MATRIX.md](LEGACY_DEPENDENCY_REPLACEMENT_MATRIX.md) | Every path that starts new work, and what replaces the old courses |
| [TEST_EVIDENCE.md](TEST_EVIDENCE.md) | What was tested, joint acceptance cases, and what is still open |

The wire format is the frozen shared contract V1-U1. Its schemas and fixtures are in [backend/contracts/studyzhouse-v1-u1](../../../backend/contracts/studyzhouse-v1-u1/README.md). It replaces the earlier OrderzHouse proposal, which was removed.

Everything is off by default. Migration 224 has not been applied to Staging or Production.
