const PROJECT_ID = process.env.GOOGLE_CLOUD_PROJECT || process.env.GCLOUD_PROJECT || 'shizuoka-english-ai';
const DATABASE_ID = process.env.FIRESTORE_DATABASE_ID || '(default)';

let cachedToken: { value: string; expiresAt: number } | null = null;

async function getAccessToken(): Promise<string> {
  if (cachedToken && Date.now() < cachedToken.expiresAt - 60_000) return cachedToken.value;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2500);
  try {
    const response = await fetch('http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token', {
      headers: { 'Metadata-Flavor': 'Google' },
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`METADATA_TOKEN_${response.status}`);
    const data = await response.json() as { access_token?: string; expires_in?: number };
    if (!data.access_token) throw new Error('METADATA_TOKEN_MISSING');
    cachedToken = {
      value: data.access_token,
      expiresAt: Date.now() + Math.max(60, Number(data.expires_in || 3000)) * 1000,
    };
    return cachedToken.value;
  } finally {
    clearTimeout(timer);
  }
}

const baseUrl = () => `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(PROJECT_ID)}/databases/${encodeURIComponent(DATABASE_ID)}/documents`;
const documentResourceName = (collection: string, id: string) => `projects/${PROJECT_ID}/databases/${DATABASE_ID}/documents/${collection}/${id}`;

function toFirestoreValue(value: unknown): any {
  if (value === null || value === undefined) return { nullValue: null };
  if (typeof value === 'string') return { stringValue: value };
  if (typeof value === 'boolean') return { booleanValue: value };
  if (typeof value === 'number') {
    return Number.isInteger(value) ? { integerValue: String(value) } : { doubleValue: value };
  }
  if (Array.isArray(value)) return { arrayValue: { values: value.map(toFirestoreValue) } };
  if (value instanceof Date) return { timestampValue: value.toISOString() };
  if (typeof value === 'object') {
    const fields: Record<string, any> = {};
    for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
      if (nested !== undefined) fields[key] = toFirestoreValue(nested);
    }
    return { mapValue: { fields } };
  }
  return { stringValue: String(value) };
}

function fromFirestoreValue(value: any): any {
  if (!value || typeof value !== 'object') return null;
  if ('stringValue' in value) return value.stringValue;
  if ('booleanValue' in value) return value.booleanValue;
  if ('integerValue' in value) return Number(value.integerValue);
  if ('doubleValue' in value) return Number(value.doubleValue);
  if ('timestampValue' in value) return value.timestampValue;
  if ('nullValue' in value) return null;
  if ('arrayValue' in value) return (value.arrayValue?.values || []).map(fromFirestoreValue);
  if ('mapValue' in value) return fromFirestoreFields(value.mapValue?.fields || {});
  return null;
}

function fromFirestoreFields(fields: Record<string, any>): Record<string, any> {
  return Object.fromEntries(Object.entries(fields || {}).map(([key, value]) => [key, fromFirestoreValue(value)]));
}

async function firestoreFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const token = await getAccessToken();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    return await fetch(`${baseUrl()}${path}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        ...(init.headers || {}),
      },
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

async function runStructuredQuery(
  structuredQuery: Record<string, any>,
  errorPrefix: string,
): Promise<Record<string, any>[]> {
  const token = await getAccessToken();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const response = await fetch(`${baseUrl()}:runQuery`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ structuredQuery }),
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`${errorPrefix}_${response.status}:${(await response.text()).slice(0, 500)}`);
    const rows = await response.json() as Array<{ document?: { fields?: Record<string, any>; name?: string } }>;
    return rows.filter((row) => row.document).map((row) => ({ ...fromFirestoreFields(row.document!.fields || {}), _name: row.document!.name }));
  } finally {
    clearTimeout(timer);
  }
}

export async function queryCollectionLatest(
  collection: string,
  orderField: string,
  limit = 100,
  fieldPaths: string[] = [],
): Promise<Record<string, any>[]> {
  const structuredQuery: Record<string, any> = {
    from: [{ collectionId: collection }],
    orderBy: [{ field: { fieldPath: orderField }, direction: 'DESCENDING' }],
    limit: Math.max(1, Math.min(1000, Math.trunc(limit) || 1)),
  };
  if (fieldPaths.length) {
    structuredQuery.select = { fields: fieldPaths.map((fieldPath) => ({ fieldPath })) };
  }
  return runStructuredQuery(structuredQuery, 'FIRESTORE_LATEST_QUERY');
}

export async function firestoreAvailable(): Promise<boolean> {
  try {
    const response = await firestoreFetch('/__health_probe__?mask.fieldPaths=missing');
    return response.status === 200 || response.status === 404;
  } catch {
    return false;
  }
}

export async function getDocument(collection: string, id: string): Promise<Record<string, any> | null> {
  const response = await firestoreFetch(`/${encodeURIComponent(collection)}/${encodeURIComponent(id)}`);
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`FIRESTORE_GET_${response.status}:${(await response.text()).slice(0, 300)}`);
  const doc = await response.json() as { fields?: Record<string, any>; name?: string };
  return { ...fromFirestoreFields(doc.fields || {}), _name: doc.name };
}

export async function setDocument(collection: string, id: string, data: Record<string, unknown>): Promise<void> {
  const fields = Object.fromEntries(Object.entries(data).filter(([, value]) => value !== undefined).map(([key, value]) => [key, toFirestoreValue(value)]));
  const response = await firestoreFetch(`/${encodeURIComponent(collection)}/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify({ fields }),
  });
  if (!response.ok) throw new Error(`FIRESTORE_SET_${response.status}:${(await response.text()).slice(0, 500)}`);
}

export async function patchDocumentField(
  collection: string,
  id: string,
  fieldPath: string,
  value: unknown,
): Promise<void> {
  const segments = fieldPath.split('.').filter(Boolean);
  if (!segments.length || segments.some((segment) => !/^[A-Za-z0-9_]+$/.test(segment))) {
    throw new Error('FIRESTORE_INVALID_FIELD_PATH');
  }
  let encoded = toFirestoreValue(value);
  for (let index = segments.length - 1; index >= 0; index -= 1) {
    encoded = { mapValue: { fields: { [segments[index]]: encoded } } };
  }
  const params = new URLSearchParams({ 'updateMask.fieldPaths': fieldPath });
  const response = await firestoreFetch(`/${encodeURIComponent(collection)}/${encodeURIComponent(id)}?${params.toString()}`, {
    method: 'PATCH',
    body: JSON.stringify({ fields: encoded.mapValue.fields }),
  });
  if (!response.ok) throw new Error(`FIRESTORE_PATCH_FIELD_${response.status}:${(await response.text()).slice(0, 500)}`);
}

export async function patchDocumentsBatch(
  collection: string,
  documents: Array<{ id: string; data: Record<string, unknown>; expectedUpdateTime?: string; createOnly?: boolean }>,
): Promise<void> {
  if (!documents.length) return;
  if (documents.length > 500) throw new Error('FIRESTORE_BATCH_TOO_LARGE');
  const writes = documents.map(({ id, data, expectedUpdateTime, createOnly }) => {
    const entries = Object.entries(data).filter(([, value]) => value !== undefined);
    if (!entries.length) throw new Error('FIRESTORE_BATCH_PATCH_EMPTY');
    return {
      update: {
        name: documentResourceName(collection, id),
        fields: Object.fromEntries(entries.map(([key, value]) => [key, toFirestoreValue(value)])),
      },
      updateMask: {
        fieldPaths: entries.map(([key]) => key),
      },
      ...(expectedUpdateTime ? { currentDocument: { updateTime: expectedUpdateTime } } : createOnly ? { currentDocument: { exists: false } } : {}),
    };
  });
  const response = await firestoreFetch(':commit', {
    method: 'POST',
    body: JSON.stringify({ writes }),
  });
  if ((response.status === 400 || response.status === 409) && documents.some((row) => row.expectedUpdateTime)) {
    const failure = await response.json() as { error?: { status?: string } };
    if (['FAILED_PRECONDITION', 'ABORTED'].includes(failure.error?.status || '')) throw new Error('RESEARCH_PARTICIPANT_REVISION_CONFLICT');
  }
  if (!response.ok) throw new Error(`FIRESTORE_BATCH_PATCH_${response.status}`);
}

export async function deleteDocumentField(collection: string, id: string, fieldPath: string): Promise<void> {
  const segments = fieldPath.split('.').filter(Boolean);
  if (!segments.length || segments.some((segment) => !/^[A-Za-z0-9_]+$/.test(segment))) {
    throw new Error('FIRESTORE_INVALID_FIELD_PATH');
  }
  const params = new URLSearchParams({ 'updateMask.fieldPaths': fieldPath });
  const response = await firestoreFetch(`/${encodeURIComponent(collection)}/${encodeURIComponent(id)}?${params.toString()}`, {
    method: 'PATCH',
    body: JSON.stringify({ fields: {} }),
  });
  if (!response.ok && response.status !== 404) {
    throw new Error(`FIRESTORE_DELETE_FIELD_${response.status}:${(await response.text()).slice(0, 500)}`);
  }
}

export async function setDocumentsBatch(
  collection: string,
  documents: Array<{ id: string; data: Record<string, unknown> }>,
): Promise<void> {
  if (!documents.length) return;
  if (documents.length > 500) throw new Error('FIRESTORE_BATCH_TOO_LARGE');
  const writes = documents.map(({ id, data }) => ({
    update: {
      name: documentResourceName(collection, id),
      fields: Object.fromEntries(Object.entries(data).filter(([, value]) => value !== undefined).map(([key, value]) => [key, toFirestoreValue(value)])),
    },
  }));
  const response = await firestoreFetch(':commit', {
    method: 'POST',
    body: JSON.stringify({ writes }),
  });
  if (!response.ok) throw new Error(`FIRESTORE_BATCH_SET_${response.status}:${(await response.text()).slice(0, 500)}`);
}

export async function queryCollection(collection: string, field: string, value: string, limit = 50): Promise<Record<string, any>[]> {
  return runStructuredQuery({
    from: [{ collectionId: collection }],
    where: { fieldFilter: { field: { fieldPath: field }, op: 'EQUAL', value: { stringValue: value } } },
    limit,
  }, 'FIRESTORE_QUERY');
}

export async function queryCollectionByEqualities(
  collection: string,
  filters: Array<{ field: string; value: string }>,
  limit = 200,
): Promise<Record<string, any>[]> {
  if (!filters.length) return [];
  const fieldFilters = filters.map(({ field, value }) => ({
    fieldFilter: { field: { fieldPath: field }, op: 'EQUAL', value: { stringValue: value } },
  }));
  const where = fieldFilters.length === 1
    ? fieldFilters[0]
    : { compositeFilter: { op: 'AND', filters: fieldFilters } };
  return runStructuredQuery({
    from: [{ collectionId: collection }],
    where,
    limit: Math.max(1, Math.min(1000, limit)),
  }, 'FIRESTORE_MULTI_QUERY');
}

export async function queryCollectionByStringRange(
  collection: string,
  field: string,
  startInclusive = '',
  endInclusive = '',
): Promise<Record<string, any>[]> {
  const start = String(startInclusive || '').trim();
  const end = String(endInclusive || '').trim();
  if (!start && !end) return listCollection(collection, 1000);
  const filters: Record<string, any>[] = [];
  if (start) filters.push({ fieldFilter: { field: { fieldPath: field }, op: 'GREATER_THAN_OR_EQUAL', value: { stringValue: start } } });
  if (end) filters.push({ fieldFilter: { field: { fieldPath: field }, op: 'LESS_THAN_OR_EQUAL', value: { stringValue: end } } });
  const where = filters.length === 1 ? filters[0] : { compositeFilter: { op: 'AND', filters } };
  return runStructuredQuery({
    from: [{ collectionId: collection }],
    where,
    orderBy: [{ field: { fieldPath: field }, direction: 'ASCENDING' }],
  }, 'FIRESTORE_RANGE_QUERY');
}

export async function queryCollectionFieldsByStringRange(
  collection: string,
  field: string,
  startInclusive = '',
  endInclusive = '',
  fieldPaths: string[] = [],
): Promise<Record<string, any>[]> {
  const start = String(startInclusive || '').trim();
  const end = String(endInclusive || '').trim();
  const filters: Record<string, any>[] = [];
  if (start) filters.push({ fieldFilter: { field: { fieldPath: field }, op: 'GREATER_THAN_OR_EQUAL', value: { stringValue: start } } });
  if (end) filters.push({ fieldFilter: { field: { fieldPath: field }, op: 'LESS_THAN_OR_EQUAL', value: { stringValue: end } } });
  const structuredQuery: Record<string, any> = {
    from: [{ collectionId: collection }],
    ...(filters.length ? { where: filters.length === 1 ? filters[0] : { compositeFilter: { op:'AND', filters } } } : {}),
    ...(start || end ? { orderBy: [{ field: { fieldPath: field }, direction:'ASCENDING' }] } : {}),
  };
  if (fieldPaths.length) structuredQuery.select = { fields: fieldPaths.map((fieldPath) => ({ fieldPath })) };
  return runStructuredQuery(structuredQuery, 'FIRESTORE_PROJECTED_RANGE_QUERY');
}

export async function listCollection(collection: string, pageSize = 200, includeVersions = false): Promise<Record<string, any>[]> {
  const safePageSize = Math.max(1, Math.min(1000, pageSize));
  const rows: Record<string, any>[] = [];
  let pageToken = '';
  do {
    const suffix = pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : '';
    const response = await firestoreFetch(`/${encodeURIComponent(collection)}?pageSize=${safePageSize}${suffix}`);
    if (!response.ok) throw new Error(`FIRESTORE_LIST_${response.status}:${(await response.text()).slice(0, 500)}`);
    const data = await response.json() as { documents?: Array<{ fields?: Record<string, any>; name?: string; updateTime?: string }>; nextPageToken?: string };
    rows.push(...(data.documents || []).map((doc) => ({ ...fromFirestoreFields(doc.fields || {}), _name: doc.name, ...(includeVersions ? { _updateTime: doc.updateTime } : {}) })));
    pageToken = typeof data.nextPageToken === 'string' ? data.nextPageToken : '';
  } while (pageToken);
  return rows;
}

export async function listCollectionFields(
  collection: string,
  fieldPaths: string[],
  pageSize = 1000,
): Promise<Record<string, any>[]> {
  const safePageSize = Math.max(1, Math.min(1000, pageSize));
  const rows: Record<string, any>[] = [];
  let pageToken = '';
  do {
    const params = new URLSearchParams({ pageSize: String(safePageSize) });
    if (pageToken) params.set('pageToken', pageToken);
    for (const fieldPath of fieldPaths) params.append('mask.fieldPaths', fieldPath);
    const response = await firestoreFetch(`/${encodeURIComponent(collection)}?${params.toString()}`);
    if (!response.ok) throw new Error(`FIRESTORE_PROJECTED_LIST_${response.status}:${(await response.text()).slice(0, 500)}`);
    const data = await response.json() as { documents?: Array<{ fields?: Record<string, any>; name?: string }>; nextPageToken?: string };
    rows.push(...(data.documents || []).map((doc) => ({ ...fromFirestoreFields(doc.fields || {}), _name: doc.name })));
    pageToken = typeof data.nextPageToken === 'string' ? data.nextPageToken : '';
  } while (pageToken);
  return rows;
}

export async function createDocumentIfAbsent(collection: string, id: string, data: Record<string, unknown>): Promise<boolean> {
  const fields = Object.fromEntries(Object.entries(data).filter(([, value]) => value !== undefined).map(([key, value]) => [key, toFirestoreValue(value)]));
  const response = await firestoreFetch(`/${encodeURIComponent(collection)}?documentId=${encodeURIComponent(id)}`, { method: 'POST', body: JSON.stringify({ fields }) });
  if (response.status === 409) return false;
  if (!response.ok) throw new Error(`FIRESTORE_CREATE_${response.status}:${(await response.text()).slice(0, 500)}`);
  return true;
}
