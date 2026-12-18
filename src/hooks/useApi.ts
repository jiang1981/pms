import { useEffect, useState } from 'react';

interface AsyncState<T> {
  data: T | null;
  loading: boolean;
  error: string | null;
  /** P1 接口错误码；旧接口为 null */
  errorCode: string | null;
}

export function useApi<T>(loader: () => Promise<T>, deps: unknown[] = []) {
  const [state, setState] = useState<AsyncState<T>>({
    data: null,
    loading: true,
    error: null,
    errorCode: null
  });
  const [version, setVersion] = useState(0);

  useEffect(() => {
    let active = true;
    setState((prev) => ({ ...prev, loading: true, error: null, errorCode: null }));
    loader()
      .then((data) => {
        if (active) setState({ data, loading: false, error: null, errorCode: null });
      })
      .catch((error: Error & { code?: string }) => {
        if (active) {
          setState({ data: null, loading: false, error: error.message, errorCode: error.code ?? null });
        }
      });
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [version, ...deps]);

  return {
    ...state,
    reload: () => setVersion((value) => value + 1),
    setData: (data: T) => setState((prev) => ({ ...prev, data }))
  };
}
