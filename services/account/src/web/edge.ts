// The web pages openpeas.com/u/* (couchship.com/u/* before 2026-12-15) and /w/api/* are forwarded by the website's CDN (CloudFront) (deploy/aws/site/main.tf). Two things need special handling:
// 1. Visitor address: what connects to our reverse proxy is the CDN's machines, so the usual way of getting the address would count all visitors coming through one data center as one person and rate limit them together.
//    The CDN adds a secret only it and we know (X-CouchShip-Edge-Key) to origin requests; only if it matches do we trust the X-CouchShip-Viewer-IP it wrote.
// 2. 403 and 404: the website's CDN is configured to replace 403/404 with the site's not-found page for the whole site, which would replace the body of API responses (which kind of error it was).
//    So for requests coming through it, 403 is changed to 409 and 404 to 410, with error.code in the body unchanged. The web page only looks at error.code, not the status code.
// Without the secret configured (self-hosted, connecting directly to the account service): neither is done.
import { isIP } from 'node:net'
import type { FastifyRequest } from 'fastify'
import { rateKeyOf } from '../security/client-ip.ts'
import { safeEqual } from '../security/crypto.ts'

export interface Edge {
  clientIp(req: FastifyRequest): string | null
  status(req: FastifyRequest, status: number): number
}

export function makeEdge(key: string | undefined): Edge {
  const fromEdge = (req: FastifyRequest): boolean => {
    const got = req.headers['x-couchship-edge-key']
    return key !== undefined && typeof got === 'string' && safeEqual(got, key)
  }
  return {
    clientIp(req) {
      if (!fromEdge(req)) return null
      const ip = req.headers['x-couchship-viewer-ip']
      return typeof ip === 'string' && isIP(ip.trim()) !== 0 ? rateKeyOf(ip.trim()) : null
    },
    status(req, status) {
      if ((status !== 403 && status !== 404) || !fromEdge(req)) return status
      return status === 403 ? 409 : 410
    },
  }
}
