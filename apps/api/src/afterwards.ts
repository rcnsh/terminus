import { AsyncLocalStorage } from 'node:async_hooks';

const request = new AsyncLocalStorage<Pick<ExecutionContext, 'waitUntil'>>();

export function duringRequest<T>(ctx: Pick<ExecutionContext, 'waitUntil'>, fn: () => T): T {
  return request.run(ctx, fn);
}

export function canOutliveRequest(): boolean {
  return request.getStore() !== undefined;
}

export function outliveRequest(work: Promise<unknown>): void {
  const settled = work.then(
    () => {},
    () => {},
  );
  request.getStore()?.waitUntil(settled);
}

export function evenIfAbandoned<T>(work: Promise<T>): Promise<T> {
  outliveRequest(work);
  return work;
}
