const key = 'ATD_WINDOWS_SANDBOX_BROKER';

// The shell hands the service one endpoint. Remove it before libraries or commands inherit env.
const names = Object.keys(process.env).filter((name) => name.toUpperCase() === key);
const first = names[0];
const endpoint = first === undefined ? undefined : process.env[first];
for (const name of names) delete process.env[name];

/** Only the trusted sandbox wrapper receives the private sibling broker's endpoint. */
export function windowsBrokerEnvironment(): Record<string, string> {
  return endpoint === undefined ? {} : { [key]: endpoint };
}
