import { createRoute } from './src/host.js'

export const inject = ['webServer']

export function apply(ctx) {
  ctx.effect(() => ctx.webServer.register(createRoute()))
}
