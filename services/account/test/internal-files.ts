// A few tests compare the code with files that are kept outside the public repository: the interface
// specification (docs/api-account.md) and the early prototypes (spikes/). Where those files are missing
// the comparing tests are skipped, and say so; everything else runs the same in both places.
import { existsSync } from 'node:fs'

const has = (rel: string): boolean => existsSync(new URL(`../../../${rel}`, import.meta.url))

export const SPEC_ONLY: { skip?: string } = has('docs/api-account.md')
  ? {}
  : { skip: 'compares the code with docs/api-account.md, which is not in this repository' }

export const SPIKES_ONLY: { skip?: string } = has('spikes')
  ? {}
  : { skip: 'reads scripts under spikes/, which is not in this repository' }

export const SITE_ONLY: { skip?: string } = has('docs/website-content')
  ? {}
  : { skip: 'reads the website texts under docs/website-content/, which are not in this repository' }

export const HOSTING_ONLY: { skip?: string } = has('deploy/aws')
  ? {}
  : { skip: 'reads our own hosting setup under deploy/aws/, which is not in this repository' }
