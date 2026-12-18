// Entry point of the web chat endpoints (S6a): clone settings and public name (clone/routes.ts), visitors (/w/api/*, /u/:name/avatar), the owner side (/v1/web/*).
// Pages made by the clone (clone/pages.ts) and reporting on the web (reports/routes.ts) belong to S6b. The web pages such as the chat page /u/:name and the report page /u/report are in pages/routes.ts (W6).
import type { FastifyInstance } from 'fastify'
import { registerAuthRoutes } from '../auth/routes.ts'
import { registerPageRoutes } from '../clone/pages.ts'
import { registerCloneRoutes } from '../clone/routes.ts'
import type { Ctx } from '../context.ts'
import { registerWebReportRoutes } from '../reports/routes.ts'
import { registerOwnerWebRoutes } from './owner-routes.ts'
import { registerPages } from './pages/routes.ts'
import { registerVisitorRoutes } from './visitor-routes.ts'

export function registerWebRoutes(app: FastifyInstance, ctx: Ctx): void {
  registerCloneRoutes(app, ctx)
  registerAuthRoutes(app, ctx, 'web')
  registerVisitorRoutes(app, ctx)
  registerPages(app, ctx)
  registerOwnerWebRoutes(app, ctx)
  registerPageRoutes(app, ctx)
  registerWebReportRoutes(app, ctx)
}
