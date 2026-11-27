import { expect, test } from "bun:test"
import { Env } from "../src/env"

test("session environment omits server credentials", () => {
  const previousPassword = process.env.FARCYSE_PASSWORD
  const previousLegacyPassword = process.env.FARCYSE_SERVER_PASSWORD
  const previousValue = process.env.FARCYSE_SESSION_ENV_TEST
  process.env.FARCYSE_PASSWORD = "password"
  process.env.FARCYSE_SERVER_PASSWORD = "legacy"
  process.env.FARCYSE_SESSION_ENV_TEST = "included"

  const environment = Env.session()

  if (previousPassword === undefined) delete process.env.FARCYSE_PASSWORD
  else process.env.FARCYSE_PASSWORD = previousPassword
  if (previousLegacyPassword === undefined) delete process.env.FARCYSE_SERVER_PASSWORD
  else process.env.FARCYSE_SERVER_PASSWORD = previousLegacyPassword
  if (previousValue === undefined) delete process.env.FARCYSE_SESSION_ENV_TEST
  else process.env.FARCYSE_SESSION_ENV_TEST = previousValue

  expect(environment.FARCYSE_PASSWORD).toBeUndefined()
  expect(environment.FARCYSE_SERVER_PASSWORD).toBeUndefined()
  expect(environment.FARCYSE_SESSION_ENV_TEST).toBe("included")
})
