// Preloaded only in this scenario's disposable server. All GitHub transport,
// including credential lookup and the clock, stays in the deterministic fixture.
import { fixtureRuntime } from '../../../src/server/services/research/github/github.fixture'
import { hostRuntime } from '../../../src/server/services/research/github/transport'

Object.assign(hostRuntime, fixtureRuntime().runtime)
