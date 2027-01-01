/**
 * Identity of a project opened over SSH. File paths inside the project stay
 * ordinary absolute paths; only the project itself needs to say which host it
 * lives on, for example in the recent-project list.
 */
const REMOTE_SCHEME = 'ssh://'

export interface RemoteProjectLocation {
  host: string
  path: string
}

export function remoteProjectIdentity(host: string, path: string): string {
  return `${REMOTE_SCHEME}${host}${path}`
}

/** The path is used verbatim, so it is not percent-decoded. */
export function parseRemoteProject(project: string): RemoteProjectLocation | null {
  if (!project.startsWith(REMOTE_SCHEME)) return null
  const rest = project.slice(REMOTE_SCHEME.length)
  const slash = rest.indexOf('/')
  return slash > 0 ? { host: rest.slice(0, slash), path: rest.slice(slash) } : null
}

/** The value that reopens a project, for both local and SSH projects. */
export function projectIdentity(root: string, remoteHost: string | null): string {
  return remoteHost ? remoteProjectIdentity(remoteHost, root) : root
}
