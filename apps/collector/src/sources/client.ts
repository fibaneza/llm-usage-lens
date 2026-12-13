// The smallest client surface the adapters need: the real AWS SDK v3 clients
// satisfy it and the tests fake it. Method syntax keeps the parameter
// bivariant so a concrete client with its own command union is assignable.
export type SdkClient = {
  send(command: { input: unknown }): Promise<unknown>;
};

export async function* paged<Page>(
  fetchPage: (token: string | undefined) => Promise<{
    page: Page;
    next: string | undefined;
  }>,
): AsyncGenerator<Page> {
  let token: string | undefined;
  do {
    const { page, next } = await fetchPage(token);
    yield page;
    token = next;
  } while (token !== undefined);
}
