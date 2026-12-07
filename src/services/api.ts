import * as SecureStore from 'expo-secure-store';
import Constants from 'expo-constants';
import { Platform } from 'react-native';
import { router } from 'expo-router';
import { ApiResponse, AuthState, SyncResponse, OperacionSync, PaginatedResponse, Contacto, Expediente, Ubicacion, Documento, Escuela, SemaforoEscuela, Anuncio, EstadoAnuncio, RutaAsesor, RutaDia, RutaPunto, AcreditadoQr, AcreditadosQrMeta, Notificacion, NotificacionesPagina, Seguimiento, CuvInfo, OficinaCita, HuecoCita, Cita, EntradaSimulador, ResultadoSimulador, Simulacion, TalonLeido } from '../types';

// Selecciona la URL según plataforma en desarrollo
// iOS simulador  → 127.0.0.1:8080
// Android emulador → 10.0.2.2:8082
const extra = Constants.expoConfig?.extra as Record<string, string> | undefined;
export const API_BASE: string =
  Platform.OS === 'ios'
    ? (extra?.apiUrlIos  ?? 'http://127.0.0.1:8080/api/v1')
    : (extra?.apiUrlAndroid ?? 'http://10.0.2.2:8082/api/v1');

const TOKEN_KEY = 'auth_token';

/**
 * Las URLs de Storage generadas por Laravel usan APP_URL (ej. http://consultoriaInmobiliaria.test).
 * En desarrollo desde la app móvil necesitamos reemplazar el origen por el de API_BASE
 * para que el dispositivo pueda resolver la URL.
 *
 * Ejemplo:
 *   http://consultoriaInmobiliaria.test/storage/expedientes/1/docs/ine.jpg
 *   → http://192.168.100.7:8080/storage/expedientes/1/docs/ine.jpg
 */
export function resolveStorageUrl(url: string | null | undefined): string | undefined {
  if (!url) return undefined;
  try {
    const apiOrigin = new URL(API_BASE).origin;          // http://192.168.100.7:8080
    const storageUrl = new URL(url);
    storageUrl.protocol = new URL(apiOrigin).protocol;
    storageUrl.hostname = new URL(apiOrigin).hostname;
    storageUrl.port     = new URL(apiOrigin).port;
    return storageUrl.toString();
  } catch {
    return url;
  }
}

// ── Token storage ──────────────────────────────────────────────────────────

export async function saveToken(token: string): Promise<void> {
  await SecureStore.setItemAsync(TOKEN_KEY, token);
}

export async function getToken(): Promise<string | null> {
  return await SecureStore.getItemAsync(TOKEN_KEY);
}

export async function removeToken(): Promise<void> {
  await SecureStore.deleteItemAsync(TOKEN_KEY);
}

/**
 * Nombre de sesión propio de esta instalación (`app-movil-<id>`).
 *
 * Al iniciar sesión el backend borra los tokens que tengan el mismo nombre.
 * Antes todos los teléfonos usaban `app-movil`, así que entrar con la misma
 * cuenta en otro dispositivo revocaba la sesión del primero: al cerrar y
 * reabrir la app, /auth/me respondía 401 y lo mandaba al login. Con un nombre
 * por instalación, cada teléfono conserva su propia sesión.
 */
const DEVICE_NAME_KEY = 'device_session_name';
export async function nombreDispositivo(): Promise<string> {
  try {
    const guardado = await SecureStore.getItemAsync(DEVICE_NAME_KEY);
    if (guardado) return guardado;
    const nuevo = `app-movil-${Platform.OS}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
    await SecureStore.setItemAsync(DEVICE_NAME_KEY, nuevo);
    return nuevo;
  } catch {
    return 'app-movil';
  }
}

// ── Fetch base con auth ────────────────────────────────────────────────────

export async function apiFetch<T>(
  path: string,
  options: RequestInit = {},
): Promise<T> {
  const token = await getToken();

  const headers: HeadersInit = {
    'Accept':       'application/json',
    'Content-Type': 'application/json',
    ...(token ? { 'Authorization': `Bearer ${token}` } : {}),
    ...(options.headers ?? {}),
  };

  const response = await fetch(`${API_BASE}${path}`, { ...options, headers });

  if (!response.ok) {
    // Solo forzamos el logout global si SÍ había un token de asesor que el
    // servidor rechazó (sesión realmente expirada). Si `token` es null, esta
    // llamada nunca debió ir autenticada como asesor (p. ej. una función
    // compartida invocada durante una sesión de acreditado) — redirigir aquí
    // cerraría una sesión de OTRO tipo de usuario que sigue siendo válida.
    // Excluir SOLO login — ahí un 401 significa "contraseña incorrecta"
    // (normal), no que la sesión expiró. Antes se excluía cualquier ruta
    // bajo /auth/, lo que sin querer también tapaba /auth/me: un 401 ahí
    // SÍ debe forzar el logout (es justo el endpoint que valida el token).
    if (response.status === 401 && token && path !== '/auth/login') {
      // Token expirado — limpiar y redirigir al login
      await SecureStore.deleteItemAsync(TOKEN_KEY).catch(() => {});
      router.replace('/(auth)/login');
      throw new Error('Sesión expirada. Inicia sesión de nuevo.');
    }
    const body = await response.json().catch(() => ({}));
    throw new Error(body?.message ?? `Error ${response.status}`);
  }

  return response.json();
}

// ── Auth ───────────────────────────────────────────────────────────────────

export async function login(email: string, password: string): Promise<AuthState> {
  const res = await apiFetch<{ token: string; user: AuthState['user'] }>('/auth/login', {
    method: 'POST',
    body:   JSON.stringify({ email, password, device_name: await nombreDispositivo() }),
  });
  await saveToken(res.token!);
  await SecureStore.setItemAsync('cached_user', JSON.stringify(res.user)).catch(() => {});
  return { user: res.user, token: res.token, isAuthenticated: true };
}

/**
 * Restaura sesión desde el token de biometría (Face ID / huella).
 *
 * No guarda ese token como sesión: lo usa solo para autenticar una vez y
 * canjearlo por un token de sesión normal aparte. Si guardáramos el mismo
 * token de biometría como sesión, un logout posterior lo revocaría (logout()
 * borra currentAccessToken()) y Face ID quedaría roto desde el primer cierre
 * de sesión hecho así.
 */
export async function loginWithToken(biometricToken: string): Promise<AuthState> {
  await saveToken(biometricToken);
  const res = await apiFetch<{ token: string; user: AuthState['user'] }>('/auth/session-from-biometric', {
    method: 'POST',
    body:   JSON.stringify({ device_name: await nombreDispositivo() }),
  });
  await saveToken(res.token);
  await SecureStore.setItemAsync('cached_user', JSON.stringify(res.user)).catch(() => {});
  return { user: res.user, token: res.token, isAuthenticated: true };
}

export async function logout(): Promise<void> {
  try {
    await apiFetch('/auth/logout', { method: 'POST' });
  } catch {
    // Si la API falla offline, igual limpiamos el token local
  }
  await removeToken();
}

/**
 * Token independiente para Face ID / huella (ver src/services/biometrics.ts).
 * Nunca reutilizar el token de sesión: logout() solo revoca ese, así que un
 * token con nombre propio ('app-movil-biometric' en el backend) sigue
 * funcionando después de cerrar sesión normalmente.
 */
export async function obtenerTokenBiometrico(): Promise<string> {
  const res = await apiFetch<{ token: string }>('/auth/biometric-token', { method: 'POST' });
  return res.token;
}

/** Revoca el token de biometría en el servidor — usado al eliminar Face ID desde el perfil. */
export async function revocarTokenBiometrico(): Promise<void> {
  await apiFetch('/auth/biometric-token', { method: 'DELETE' });
}

/**
 * Solicita la cancelación/desactivación de la cuenta del usuario.
 * Requerimiento de Apple App Store.
 * Desactiva la cuenta en el servidor y revoca todos los tokens.
 */
export async function solicitarCancelacionCuenta(): Promise<void> {
  await apiFetch('/auth/solicitar-cancelacion', { method: 'POST' });
  await removeToken();
}

export async function getMe(): Promise<AuthState['user']> {
  const res = await apiFetch<ApiResponse<AuthState['user']>>('/auth/me');
  const u = res.data;
  if (u?.foto_perfil_url) {
    u.foto_perfil_url = resolveStorageUrl(u.foto_perfil_url);
  }
  return u;
}

export async function updatePerfil(data: {
  name?: string;
  telefono?: string;
}): Promise<AuthState['user']> {
  const res = await apiFetch<{ message: string; data: AuthState['user'] }>('/auth/perfil', {
    method: 'PUT',
    body:   JSON.stringify(data),
  });
  const u = res.data;
  if (u?.foto_perfil_url) {
    u.foto_perfil_url = resolveStorageUrl(u.foto_perfil_url);
  }
  return u;
}

export async function subirFotoPerfil(uri: string): Promise<string | null> {
  const token = await getToken();
  const formData = new FormData();
  formData.append('foto', {
    uri,
    name: 'selfie.jpg',
    type: 'image/jpeg',
  } as unknown as Blob);

  const response = await fetch(`${API_BASE}/auth/perfil/foto`, {
    method:  'POST',
    headers: {
      'Accept':        'application/json',
      'Authorization': `Bearer ${token}`,
    },
    body: formData,
  });

  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(body?.message ?? `Error ${response.status}`);
  }

  const res = await response.json();
  return resolveStorageUrl(res.foto_perfil_url) ?? null;
}

// ── Asesores (solo para super_admin) ──────────────────────────────────────

export interface AsesorBasico { id: number; name: string; email: string; }

/** Lista de asesores activos para el dropdown de filtro del super_admin */
export async function getAsesores(): Promise<AsesorBasico[]> {
  const res = await apiFetch<{ data: AsesorBasico[] }>('/auth/asesores');
  return res.data;
}

// ── Bandeja de notificaciones (solo lectura, nunca se borran) ─────────────

export async function getNotificaciones(pagina = 1): Promise<NotificacionesPagina> {
  return apiFetch<NotificacionesPagina>(`/notificaciones?page=${pagina}`);
}

export async function getNotificacionesNoLeidas(): Promise<number> {
  const r = await apiFetch<{ no_leidas: number }>('/notificaciones/no-leidas');
  return r.no_leidas ?? 0;
}

export async function marcarNotificacionLeida(id: string): Promise<Notificacion> {
  const r = await apiFetch<{ data: Notificacion }>(`/notificaciones/${id}/leer`, { method: 'PUT' });
  return r.data;
}

export async function marcarTodasLeidas(): Promise<void> {
  await apiFetch('/notificaciones/leer-todas', { method: 'PUT' });
}

// ── Seguimiento del trámite y CUV (super admin) ───────────────────────────

/** Los dos pasos sin evento del sistema: en_unidad_valuacion | firma. */
export async function avanzarSeguimiento(expedienteId: number, paso: 'en_unidad_valuacion' | 'firma'): Promise<Seguimiento> {
  const r = await apiFetch<{ seguimiento: Seguimiento }>(`/expedientes/${expedienteId}/seguimiento`, {
    method: 'POST', body: JSON.stringify({ paso }),
  });
  return r.seguimiento;
}

/** CUV de 16 dígitos con foto o PDF opcional. */
export async function registrarCuv(expedienteId: number, cuv: string, archivo?: { uri: string; mimeType: string; nombre: string }): Promise<{ cuv_info: CuvInfo; seguimiento: Seguimiento }> {
  const token = await getToken();
  const form  = new FormData();
  form.append('cuv', cuv);
  if (archivo) form.append('archivo', { uri: archivo.uri, type: archivo.mimeType, name: archivo.nombre } as unknown as Blob);
  const res = await fetch(`${API_BASE}/expedientes/${expedienteId}/cuv`, {
    method: 'POST', headers: { Accept: 'application/json', Authorization: `Bearer ${token}` }, body: form,
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body?.errors ? Object.values(body.errors as Record<string, string[]>).flat().join(' ') : (body?.message ?? `Error ${res.status}`));
  return body;
}

// ── Citas ─────────────────────────────────────────────────────────────────

export async function getOficinasCitas(): Promise<OficinaCita[]> {
  return (await apiFetch<{ data: OficinaCita[] }>('/citas/oficinas')).data;
}

export async function getDisponibilidadCitas(coberturaId: number, fecha: string, tipo: 'oficina' | 'domicilio'): Promise<HuecoCita[]> {
  return (await apiFetch<{ data: HuecoCita[] }>(`/citas/disponibilidad?cobertura_id=${coberturaId}&fecha=${fecha}&tipo=${tipo}`)).data;
}

export async function getCitas(params?: { desde?: string; hasta?: string; estado?: string }): Promise<{ data: Cita[]; meta: { total: number; solicitadas: number; hoy: number } }> {
  const qs = new URLSearchParams(Object.fromEntries(Object.entries(params ?? {}).filter(([, v]) => v) as [string, string][])).toString();
  return apiFetch(`/citas${qs ? `?${qs}` : ''}`);
}

export async function getCita(id: number): Promise<Cita> {
  return (await apiFetch<{ data: Cita }>(`/citas/${id}`)).data;
}

export async function crearCita(d: { cobertura_id: number; tipo: 'oficina' | 'domicilio'; inicia_at: string; contacto_id?: number; expediente_id?: number; direccion?: string; notas?: string }): Promise<Cita> {
  return (await apiFetch<{ data: Cita }>('/citas', { method: 'POST', body: JSON.stringify(d) })).data;
}

export const confirmarCita = async (id: number): Promise<Cita> => (await apiFetch<{ data: Cita }>(`/citas/${id}/confirmar`, { method: 'PUT' })).data;
export const reagendarCita = async (id: number, inicia_at: string): Promise<Cita> => (await apiFetch<{ data: Cita }>(`/citas/${id}/reagendar`, { method: 'PUT', body: JSON.stringify({ inicia_at }) })).data;
export const cancelarCita  = async (id: number, motivo?: string): Promise<Cita> => (await apiFetch<{ data: Cita }>(`/citas/${id}/cancelar`, { method: 'PUT', body: JSON.stringify({ motivo }) })).data;
export const marcarCita    = async (id: number, asistio: boolean): Promise<Cita> => (await apiFetch<{ data: Cita }>(`/citas/${id}/realizada`, { method: 'PUT', body: JSON.stringify({ asistio }) })).data;

// ── Registrados con mi QR (cuentas de la app ligadas al asesor) ────────────

export async function getAcreditadosQr(asesorId?: number): Promise<{ data: AcreditadoQr[]; meta: AcreditadosQrMeta }> {
  const qs = asesorId ? `?asesor_id=${asesorId}` : '';
  return apiFetch<{ data: AcreditadoQr[]; meta: AcreditadosQrMeta }>(`/acreditados-qr${qs}`);
}

// ── Prospectos ─────────────────────────────────────────────────────────────

export async function getContactos(params?: { estado?: string; q?: string; page?: number; asesor_id?: number }): Promise<PaginatedResponse<Contacto>> {
  const p: Record<string, string> = {};
  if (params?.q)         p['q']         = params.q;
  if (params?.estado)    p['estado']     = params.estado;
  if (params?.page)      p['page']       = String(params.page);
  if (params?.asesor_id) p['asesor_id']  = String(params.asesor_id);
  const qs = new URLSearchParams(p).toString();
  return apiFetch<PaginatedResponse<Contacto>>(`/contactos${qs ? `?${qs}` : ''}`);
}

export async function getContacto(id: number): Promise<Contacto> {
  const res = await apiFetch<ApiResponse<Contacto>>(`/contactos/${id}`);
  const c = res.data;
  if (c?.foto_url)                  c.foto_url                  = resolveStorageUrl(c.foto_url);
  if (c?.simulador_screenshot_url)  c.simulador_screenshot_url  = resolveStorageUrl(c.simulador_screenshot_url);
  return c;
}

export async function createContacto(data: Partial<Contacto>): Promise<Contacto> {
  const res = await apiFetch<ApiResponse<Contacto>>('/contactos', {
    method: 'POST',
    body:   JSON.stringify(data),
  });
  return res.data;
}

export async function updateContacto(id: number, data: Partial<Contacto>): Promise<Contacto> {
  const res = await apiFetch<ApiResponse<Contacto>>(`/contactos/${id}`, {
    method: 'PUT',
    body:   JSON.stringify(data),
  });
  return res.data;
}

export async function uploadFotoContacto(
  id: number,
  foto: { uri: string; name: string; type: string },
): Promise<Contacto> {
  const form = new FormData();
  form.append('foto', { uri: foto.uri, name: foto.name, type: foto.type } as any);
  const res = await apiFetch<ApiResponse<Contacto>>(`/contactos/${id}/foto`, {
    method:  'POST',
    body:    form,
    headers: {}, // deja que fetch ponga el Content-Type multipart automáticamente
  });
  return res.data;
}

export async function uploadSimuladorScreenshot(
  id: number,
  screenshot: { uri: string; name: string; type: string },
): Promise<Contacto> {
  const form = new FormData();
  form.append('screenshot', { uri: screenshot.uri, name: screenshot.name, type: screenshot.type } as any);
  const res = await apiFetch<ApiResponse<Contacto>>(`/contactos/${id}/simulador-screenshot`, {
    method:  'POST',
    body:    form,
    headers: {},
  });
  const c = res.data;
  if (c?.simulador_screenshot_url) c.simulador_screenshot_url = resolveStorageUrl(c.simulador_screenshot_url);
  return c;
}

// ── Expedientes ────────────────────────────────────────────────────────────

export async function getExpedientes(params?: { estado?: string; etapa?: string; asesor_id?: number }): Promise<PaginatedResponse<Expediente>> {
  const p: Record<string, string> = Object.fromEntries(
    Object.entries(params ?? {})
      .filter(([, v]) => v !== undefined && v !== '')
      .map(([k, v]) => [k, String(v)])
  );
  const qs = new URLSearchParams(p).toString();
  const res = await apiFetch<PaginatedResponse<Expediente>>(`/expedientes${qs ? `?${qs}` : ''}`);
  // Resolver foto del contacto para cada expediente
  res.data = res.data.map(exp => {
    if (exp.contacto?.foto_url)
      exp.contacto.foto_url = resolveStorageUrl(exp.contacto.foto_url);
    return exp;
  });
  return res;
}

export async function getExpediente(id: number): Promise<Expediente> {
  const res = await apiFetch<ApiResponse<Expediente>>(`/expedientes/${id}`);
  const exp = res.data;
  if (exp.contacto?.foto_url)
    exp.contacto.foto_url = resolveStorageUrl(exp.contacto.foto_url);
  if (exp.contacto?.simulador_screenshot_url)
    exp.contacto.simulador_screenshot_url = resolveStorageUrl(exp.contacto.simulador_screenshot_url);
  return exp;
}

export async function createExpediente(data: Partial<Expediente>): Promise<Expediente> {
  const res = await apiFetch<ApiResponse<Expediente>>('/expedientes', {
    method: 'POST',
    body:   JSON.stringify(data),
  });
  return res.data;
}

// ── Contratos ──────────────────────────────────────────────────────────────

export interface ContratoPrestacionServiciosConfig {
  site_name:                          string;
  firma_prestador:                    string;
  firma_juridico:                     string;
  domicilio_juridico:                 string;
  contrato_intro:                     string;
  contrato_declaraciones_prestador:   string;
  contrato_declaraciones_interesado:  string;
  contrato_clausulas:                 string;
  domicilio_prestador:                string;
}

/** Texto configurable del contrato — se llama solo durante sincronizar() (offline.ts) */
export async function getContratoPrestacionServiciosConfig(): Promise<ContratoPrestacionServiciosConfig> {
  const res = await apiFetch<ApiResponse<ContratoPrestacionServiciosConfig>>('/contratos/prestacion-servicios/config');
  return res.data;
}

/** Guarda el texto de la plantilla — solo super_admin (el backend debe validar el rol también). */
export async function updateContratoPrestacionServiciosConfig(
  config: ContratoPrestacionServiciosConfig,
): Promise<ContratoPrestacionServiciosConfig> {
  const res = await apiFetch<ApiResponse<ContratoPrestacionServiciosConfig>>('/contratos/prestacion-servicios/config', {
    method: 'PUT',
    body:   JSON.stringify(config),
  });
  return res.data;
}

// ── Documentos ─────────────────────────────────────────────────────────────

/** POST multipart de un documento; la ruta decide si va a un expediente o a un prospecto. */
async function postDocumento(path: string, uri: string, tipo: string, notas?: string, mimeType?: string, seccion?: string): Promise<Documento> {
  const token = await getToken();
  const mime = mimeType ?? 'image/jpeg';
  const ext  = mime === 'application/pdf' ? 'pdf' : mime.split('/')[1] ?? 'jpg';
  const formData = new FormData();
  formData.append('archivo', { uri, type: mime, name: `doc_${Date.now()}.${ext}` } as unknown as Blob);
  formData.append('tipo_documento', tipo);
  if (seccion) formData.append('seccion', seccion);
  if (notas)   formData.append('notas', notas);

  const response = await fetch(`${API_BASE}${path}`, {
    method:  'POST',
    headers: {
      'Accept':        'application/json',
      'Authorization': `Bearer ${token}`,
    },
    body: formData,
  });

  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(body?.message ?? `Error al subir documento: ${response.status}`);
  }
  const res = await response.json();
  const doc: Documento = res.data;
  return { ...doc, url: resolveStorageUrl(doc.url) };
}

export function uploadDocumento(expedienteId: number, uri: string, tipo: string, notas?: string, mimeType?: string, seccion?: string): Promise<Documento> {
  return postDocumento(`/expedientes/${expedienteId}/documentos`, uri, tipo, notas, mimeType, seccion);
}

// ── PDF con varios documentos (se separa en el servidor) ──────────────────────

export interface PaginaPdfCombinado {
  numero:        number;
  tipo:          string | null;
  tipo_label:    string | null;
  otra_persona:  boolean;
  miniatura_url: string;
}

export interface GrupoPdfCombinado {
  tipo:           string;
  tipo_documento: string;
  seccion:        string;
  otra_persona:   boolean;
  curp:           string | null;
  paginas:        number[];
}

export interface AnalisisPdfCombinado {
  id:              number;
  total_paginas:   number;
  paginas:         PaginaPdfCombinado[];
  grupos:          GrupoPdfCombinado[];
  sin_identificar: number[];
  opciones:        { nombre: string; seccion: string }[];
}

async function errorDeRespuesta(response: Response, porDefecto: string): Promise<Error> {
  const body = await response.json().catch(() => ({}));
  const errores = body?.errors ? Object.values(body.errors as Record<string, string[]>).flat().join(' ') : '';
  return new Error(errores || body?.message || `${porDefecto} (${response.status})`);
}

/** Sube el PDF completo; el servidor lee cada página y propone cómo separarlo. No guarda nada aún. */
export async function analizarPdfCombinado(expedienteId: number, uri: string, nombre: string): Promise<AnalisisPdfCombinado> {
  const token = await getToken();
  const formData = new FormData();
  formData.append('archivo', { uri, type: 'application/pdf', name: nombre || `expediente_${Date.now()}.pdf` } as unknown as Blob);

  const response = await fetch(`${API_BASE}/expedientes/${expedienteId}/documentos/pdf-combinado`, {
    method:  'POST',
    headers: { 'Accept': 'application/json', 'Authorization': `Bearer ${token}` },
    body:    formData,
  });
  if (!response.ok) throw await errorDeRespuesta(response, 'No se pudo analizar el PDF');

  return (await response.json()).data as AnalisisPdfCombinado;
}

/** Guarda un documento por grupo, con las páginas que confirmó el asesor. */
export async function confirmarPdfCombinado(
  expedienteId: number,
  cargaId: number,
  grupos: { tipo_documento: string; seccion: string; paginas: number[] }[],
): Promise<{ message: string }> {
  return apiFetch<{ message: string }>(`/expedientes/${expedienteId}/documentos/pdf-combinado/${cargaId}/confirmar`, {
    method: 'POST',
    body:   JSON.stringify({ grupos }),
  });
}

// ── Simulador de crédito FOVISSSTE ────────────────────────────────────────────

export interface ParametrosSimulador {
  tasas:        Record<'uma' | 'pesos', { min: number; max: number; default: number }>;
  plazo_maximo: number;
  uma_mensual:  number;
  tope_uma:     number;
  tope_pesos:   number;
}

export async function getParametrosSimulador(): Promise<ParametrosSimulador> {
  return (await apiFetch<{ data: ParametrosSimulador }>('/simulador/parametros')).data;
}

/** Lee los 5 seguros ISSSTE de un talón (PDF o foto). Puede traer varios talones (uno por página). */
export async function leerTalon(uri: string, mimeType: string, nombre: string): Promise<TalonLeido[]> {
  const token = await getToken();
  const formData = new FormData();
  formData.append('archivo', { uri, type: mimeType, name: nombre } as unknown as Blob);

  const response = await fetch(`${API_BASE}/simulador/talon`, {
    method:  'POST',
    headers: { 'Accept': 'application/json', 'Authorization': `Bearer ${token}` },
    body:    formData,
  });
  if (!response.ok) throw await errorDeRespuesta(response, 'No se pudo leer el talón');

  return (await response.json()).data as TalonLeido[];
}

export async function calcularSimulacion(entrada: EntradaSimulador): Promise<ResultadoSimulador> {
  return (await apiFetch<{ data: ResultadoSimulador }>('/simulador/calcular', { method: 'POST', body: JSON.stringify(entrada) })).data;
}

/** Guarda la simulación; con contactoId queda ligada a ese prospecto. */
export async function guardarSimulacion(entrada: EntradaSimulador, contactoId?: number): Promise<Simulacion> {
  return (await apiFetch<{ data: Simulacion }>('/simulaciones', {
    method: 'POST',
    body:   JSON.stringify({ ...entrada, ...(contactoId ? { contacto_id: contactoId } : {}) }),
  })).data;
}

export async function vincularSimulacion(simulacionId: number, contactoId: number): Promise<Simulacion> {
  return (await apiFetch<{ data: Simulacion }>(`/simulaciones/${simulacionId}/prospecto`, {
    method: 'PUT',
    body:   JSON.stringify({ contacto_id: contactoId }),
  })).data;
}

export async function getSimulacionesProspecto(contactoId: number): Promise<Simulacion[]> {
  return (await apiFetch<{ data: Simulacion[] }>(`/contactos/${contactoId}/simulaciones`)).data;
}

/** Documentos ya subidos del expediente (sin los renglones de checklist vacíos). */
export async function getDocumentosExpediente(expedienteId: number): Promise<Documento[]> {
  const res = await apiFetch<{ data: Documento[] }>(`/expedientes/${expedienteId}/documentos`);
  return res.data.filter(d => d.tiene_archivo);
}

export async function deleteDocumento(expedienteId: number, documentoId: number): Promise<void> {
  await apiFetch(`/expedientes/${expedienteId}/documentos/${documentoId}`, { method: 'DELETE' });
}

// ── Contratos generados (historial en backend) ────────────────────────────

export interface ContratoGeneradoUploadParams {
  localId:               string;
  folio?:                string | null;
  tipoTramite?:           string | null;
  ciudad?:                string | null;
  acreditadoNombre:       string;
  acreditadoCurp?:        string | null;
  acreditadoRfc?:         string | null;
  acreditadoNss?:         string | null;
  acreditadoClaveElector?: string | null;
  acreditadoDomicilio?:   string | null;
  solidarioNombre:        string;
  solidarioCurp?:         string | null;
  solidarioRfc?:          string | null;
  solidarioDomicilio?:    string | null;
  montoCredito?:          number | null;
  honorariosPorcentaje?:  number | null;
  honorariosMonto?:       number | null;
  pdfUri:                 string;
  ineAcreditadoUri?:      string | null;
  ineSolidarioUri?:       string | null;
}

/** Sube el PDF de un contrato generado + las fotos de INE capturadas, como historial en el backend. */
export async function uploadContratoGenerado(params: ContratoGeneradoUploadParams): Promise<{ id: number }> {
  const token = await getToken();
  const formData = new FormData();

  formData.append('local_id', params.localId);
  if (params.folio)                    formData.append('folio', params.folio);
  if (params.tipoTramite)              formData.append('tipo_tramite', params.tipoTramite);
  if (params.ciudad)                   formData.append('ciudad', params.ciudad);
  formData.append('acreditado_nombre', params.acreditadoNombre);
  if (params.acreditadoCurp)           formData.append('acreditado_curp', params.acreditadoCurp);
  if (params.acreditadoRfc)            formData.append('acreditado_rfc', params.acreditadoRfc);
  if (params.acreditadoNss)            formData.append('acreditado_nss', params.acreditadoNss);
  if (params.acreditadoClaveElector)   formData.append('acreditado_clave_elector', params.acreditadoClaveElector);
  if (params.acreditadoDomicilio)      formData.append('acreditado_domicilio', params.acreditadoDomicilio);
  formData.append('solidario_nombre', params.solidarioNombre);
  if (params.solidarioCurp)            formData.append('solidario_curp', params.solidarioCurp);
  if (params.solidarioRfc)             formData.append('solidario_rfc', params.solidarioRfc);
  if (params.solidarioDomicilio)       formData.append('solidario_domicilio', params.solidarioDomicilio);
  if (params.montoCredito != null)          formData.append('monto_credito', String(params.montoCredito));
  if (params.honorariosPorcentaje != null)  formData.append('honorarios_porcentaje', String(params.honorariosPorcentaje));
  if (params.honorariosMonto != null)       formData.append('honorarios_monto', String(params.honorariosMonto));

  formData.append('pdf', { uri: params.pdfUri, type: 'application/pdf', name: `contrato_${Date.now()}.pdf` } as unknown as Blob);
  if (params.ineAcreditadoUri) {
    formData.append('ine_acreditado', { uri: params.ineAcreditadoUri, type: 'image/jpeg', name: `ine_acreditado_${Date.now()}.jpg` } as unknown as Blob);
  }
  if (params.ineSolidarioUri) {
    formData.append('ine_solidario', { uri: params.ineSolidarioUri, type: 'image/jpeg', name: `ine_solidario_${Date.now()}.jpg` } as unknown as Blob);
  }

  const response = await fetch(`${API_BASE}/contratos/generados`, {
    method:  'POST',
    headers: {
      'Accept':        'application/json',
      'Authorization': `Bearer ${token}`,
    },
    body: formData,
  });

  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(body?.message ?? `Error al subir el contrato: ${response.status}`);
  }
  const res = await response.json();
  return { id: res.data.id };
}

export interface ContratoGeneradoRemoto {
  id:                    number;
  local_id:              string;
  folio:                 string | null;
  acreditado_nombre:     string;
  created_at:            string;
  tiene_pdf:             boolean;
  tiene_ine_acreditado:  boolean;
  tiene_ine_solidario:   boolean;
}

/**
 * Historial de contratos generados guardado en el backend (independiente de
 * la caché local en AsyncStorage). Sirve para reconstruir la pantalla de
 * historial cuando la caché local está vacía, por ejemplo tras desinstalar
 * y reinstalar la app.
 */
export async function getContratosGeneradosRemoto(): Promise<ContratoGeneradoRemoto[]> {
  const res = await apiFetch<{ data: ContratoGeneradoRemoto[] }>('/contratos/generados');
  return res.data;
}

/** URLs firmadas (5 min) para ver/compartir el PDF y las INEs de un contrato ya subido al backend. */
export interface ContratoGeneradoUrls {
  pdf_url?: string;
  ine_acreditado_url?: string;
  ine_solidario_url?: string;
  pagare_url?: string;
  regresion_fases_url?: string;
}

export async function getContratoGeneradoUrls(id: number): Promise<ContratoGeneradoUrls> {
  const res = await apiFetch<ContratoGeneradoUrls & { expira_en: number }>(
    `/contratos/generados/${id}/ver`
  );
  return {
    pdf_url:            resolveStorageUrl(res.pdf_url),
    ine_acreditado_url: resolveStorageUrl(res.ine_acreditado_url),
    ine_solidario_url:  resolveStorageUrl(res.ine_solidario_url),
    pagare_url:          resolveStorageUrl(res.pagare_url),
    regresion_fases_url: resolveStorageUrl(res.regresion_fases_url),
  };
}

/**
 * Obtiene una URL firmada temporal (5 min) para ver/descargar el documento.
 * La URL apunta al endpoint de descarga de Laravel, no al archivo directamente.
 */
export async function getDocumentoUrl(expedienteId: number, documentoId: number): Promise<string> {
  const res = await apiFetch<{ url: string; expira_en: number }>(
    `/expedientes/${expedienteId}/documentos/${documentoId}/ver`
  );
  // La firma se generó con APP_URL (consultoriaInmobiliaria.test).
  // Reemplazamos solo el origen para que el móvil pueda resolver la IP,
  // pero mantenemos path+query intactos para que la firma siga siendo válida
  // (Laravel valida contra el host del request entrante, que llega como APP_URL via nginx).
  return resolveStorageUrl(res.url) ?? res.url;
}

export async function reemplazarDocumento(expedienteId: number, documentoId: number, uri: string, mimeType?: string): Promise<Documento> {
  const token = await getToken();
  const mime = mimeType ?? 'image/jpeg';
  const ext  = mime === 'application/pdf' ? 'pdf' : mime.split('/')[1] ?? 'jpg';
  const formData = new FormData();
  formData.append('archivo', { uri, type: mime, name: `doc_${Date.now()}.${ext}` } as unknown as Blob);

  const response = await fetch(`${API_BASE}/expedientes/${expedienteId}/documentos/${documentoId}/reemplazar`, {
    method:  'POST',
    headers: { 'Accept': 'application/json', 'Authorization': `Bearer ${token}` },
    body:    formData,
  });

  if (!response.ok) throw new Error(`Error al reemplazar documento: ${response.status}`);
  const res = await response.json();
  const doc: Documento = res.data;
  return { ...doc, url: resolveStorageUrl(doc.url) };
}

/** Solo administradores: envía a su correo el enlace para descargar la carpeta (ZIP) del expediente */
export async function enviarCarpetaExpediente(expedienteId: number): Promise<{ message: string; email: string }> {
  return apiFetch<{ message: string; email: string }>(`/expedientes/${expedienteId}/enviar-carpeta`, { method: 'POST' });
}

/** Solo administradores: da por válido un documento */
export async function validarDocumento(expedienteId: number, documentoId: number): Promise<Documento> {
  const res = await apiFetch<ApiResponse<Documento>>(`/expedientes/${expedienteId}/documentos/${documentoId}/validar`, { method: 'POST' });
  return { ...res.data, url: resolveStorageUrl(res.data.url) };
}

/** Solo administradores: marca un documento como no válido — se guarda el motivo y el acreditado lo ve */
export async function rechazarDocumento(expedienteId: number, documentoId: number, motivo: string): Promise<Documento> {
  const res = await apiFetch<ApiResponse<Documento>>(`/expedientes/${expedienteId}/documentos/${documentoId}/rechazar`, {
    method: 'POST',
    body:   JSON.stringify({ motivo }),
  });
  return { ...res.data, url: resolveStorageUrl(res.data.url) };
}

/** Solo administradores: pide al acreditado un documento que faltaba, con una nota que explica cuál. Le llega un push. */
export async function solicitarDocumentoFaltante(expedienteId: number, nota: string, para?: 'acreditado' | 'asesor'): Promise<Documento> {
  const res = await apiFetch<ApiResponse<Documento>>(`/expedientes/${expedienteId}/documentos-solicitados`, {
    method: 'POST',
    body:   JSON.stringify({ nota, para }),
  });
  return res.data;
}

// ── Ubicaciones ────────────────────────────────────────────────────────────

export async function registrarUbicacion(data: Omit<Ubicacion, 'id'>): Promise<Ubicacion> {
  const res = await apiFetch<ApiResponse<Ubicacion>>('/ubicaciones', {
    method: 'POST',
    body:   JSON.stringify(data),
  });
  return res.data;
}

export async function getUbicacionesMapa(params?: { asesor_id?: number }): Promise<Ubicacion[]> {
  const qs = params?.asesor_id ? `?asesor_id=${params.asesor_id}` : '';
  const res = await apiFetch<ApiResponse<Ubicacion[]>>(`/ubicaciones/mapa${qs}`);
  // Resolver URLs de fotos para acceso desde móvil en dev
  return res.data.map(u => ({
    ...u,
    contacto_foto_url: u.contacto_foto_url ? resolveStorageUrl(u.contacto_foto_url) ?? u.contacto_foto_url : null,
    fotos: u.fotos?.map(f => ({ ...f, url: resolveStorageUrl(f.url) ?? f.url })),
  }));
}

export async function subirFotosVisita(
  ubicacionId: number,
  fotos: { uri: string; name: string; type: string }[],
): Promise<{ id: number; url: string }[]> {
  const token = await getToken();
  const form  = new FormData();

  fotos.forEach((f) => {
    form.append('fotos[]', { uri: f.uri, name: f.name, type: f.type } as unknown as Blob);
  });

  const response = await fetch(`${API_BASE}/ubicaciones/${ubicacionId}/fotos`, {
    method:  'POST',
    headers: { Authorization: `Bearer ${token}` },
    body:    form,
  });

  if (!response.ok) {
    const err = await response.json().catch(() => ({}));
    throw new Error(err?.message ?? `Error ${response.status} al subir fotos`);
  }

  const res = await response.json();
  return res.data;
}

// ── Escuelas ───────────────────────────────────────────────────────────────

/** Buscador de escuelas para vincular prospectos */
export async function getEscuelas(q?: string): Promise<Escuela[]> {
  const qs = q ? `?q=${encodeURIComponent(q)}` : '';
  const res = await apiFetch<ApiResponse<Escuela[]>>(`/escuelas${qs}`);
  return res.data;
}

/** Cambia el semáforo de una escuela */
export async function actualizarSemaforoEscuela(
  id: number,
  semaforo: SemaforoEscuela,
  semaforo_notas?: string,
): Promise<Ubicacion> {
  const res = await apiFetch<ApiResponse<Ubicacion>>(`/ubicaciones/${id}/semaforo`, {
    method: 'PATCH',
    body:   JSON.stringify({ semaforo, semaforo_notas }),
  });
  return res.data;
}

// ── Anuncios ───────────────────────────────────────────────────────────────

/** Anuncios para el mapa: el asesor recibe solo los suyos; el super_admin, los de todos. */
export async function getAnunciosMapa(): Promise<Anuncio[]> {
  const res = await apiFetch<ApiResponse<Anuncio[]>>('/anuncios/mapa');
  return res.data.map(a => ({
    ...a,
    fotos: a.fotos?.map(f => ({ ...f, url: resolveStorageUrl(f.url) ?? f.url })),
  }));
}

/** Registra un anuncio colocado por el asesor */
export async function registrarAnuncio(data: Omit<Anuncio, 'id' | 'fotos'>): Promise<Anuncio> {
  const res = await apiFetch<ApiResponse<Anuncio>>('/anuncios', {
    method: 'POST',
    body:   JSON.stringify(data),
  });
  return res.data;
}

/** Marca un anuncio como retirado o lo reactiva */
export async function actualizarEstadoAnuncio(id: number, estado: EstadoAnuncio): Promise<Anuncio> {
  const res = await apiFetch<ApiResponse<Anuncio>>(`/anuncios/${id}/estado`, {
    method: 'PATCH',
    body:   JSON.stringify({ estado }),
  });
  return res.data;
}

/** Sube fotos del anuncio */
export async function subirFotosAnuncio(
  anuncioId: number,
  fotos: { uri: string; name: string; type: string }[],
): Promise<{ id: number; url: string }[]> {
  const token = await getToken();
  const form  = new FormData();
  fotos.forEach(f => {
    form.append('fotos[]', { uri: f.uri, name: f.name, type: f.type } as unknown as Blob);
  });
  const response = await fetch(`${API_BASE}/anuncios/${anuncioId}/fotos`, {
    method:  'POST',
    headers: { Authorization: `Bearer ${token}` },
    body:    form,
  });
  if (!response.ok) {
    const err = await response.json().catch(() => ({}));
    throw new Error(err?.message ?? `Error ${response.status} al subir fotos`);
  }
  const res = await response.json();
  return res.data;
}

export async function syncBatch(operaciones: OperacionSync[]): Promise<SyncResponse> {
  return apiFetch<SyncResponse>('/sync', {
    method: 'POST',
    body:   JSON.stringify({ operaciones }),
  });
}

// ── Dispositivos FCM ───────────────────────────────────────────────────────

export async function registrarDispositivo(fcmToken: string, plataforma: 'ios' | 'android'): Promise<void> {
  await apiFetch('/dispositivos', {
    method: 'POST',
    body:   JSON.stringify({ fcm_token: fcmToken, plataforma }),
  });
}

// ── Route Points ───────────────────────────────────────────────────────────────

export interface RoutePointPayload {
  lat:       number;
  lng:       number;
  precision: number;
  velocidad: number;
  timestamp: string;
}

export async function guardarPuntosRuta(puntos: RoutePointPayload[]): Promise<{ saved: number; ids: number[] }> {
  const res = await apiFetch<ApiResponse<{ saved: number; ids: number[] }>>('/routes/points', {
    method: 'POST',
    body:   JSON.stringify({ points: puntos }),
  });
  return res.data;
}

// ── Rutas ───────────────────────────────────────────────────────────────────

export async function getRutasAsesores(): Promise<RutaAsesor[]> {
  const res = await apiFetch<ApiResponse<RutaAsesor[]>>('/routes/asesores');
  return res.data;
}

/** asesorId="todos" (solo super_admin) trae la unión de fechas de todos los asesores */
export async function getRutasDias(asesorId: number | 'todos'): Promise<RutaDia[]> {
  const res = await apiFetch<ApiResponse<RutaDia[]>>(`/routes/dias?asesor_id=${asesorId}`);
  return res.data;
}

/** asesorId="todos" (solo super_admin) trae los puntos de todos los asesores, cada uno con asesor_id/asesor_nombre */
export async function getRutasPuntos(asesorId: number | 'todos', fecha: string): Promise<RutaPunto[]> {
  const res = await apiFetch<ApiResponse<RutaPunto[]>>(`/routes/points?asesor_id=${asesorId}&fecha=${fecha}`);
  return res.data;
}
