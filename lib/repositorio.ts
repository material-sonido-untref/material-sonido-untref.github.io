'use client'

import useSWR from 'swr'
import { APPS_SCRIPT_URL } from '@/lib/config'

export const MAX_BYTES = 20 * 1024 * 1024
export const MIME_PERMITIDOS = ['application/pdf', 'image/jpeg', 'image/png'] as const

export const TIPOS = [
  { value: 'examen', label: 'Examen' },
  { value: 'apunte', label: 'Apunte' },
  { value: 'otro', label: 'Otro' },
] as const

export type TipoMaterial = (typeof TIPOS)[number]['value']

export const CUATRIMESTRES = [
  { value: 1, label: '1er cuatrimestre', corto: '1.º' },
  { value: 2, label: '2do cuatrimestre', corto: '2.º' },
] as const

export type Cuatrimestre = (typeof CUATRIMESTRES)[number]['value']

export const EXAMENES = [
  { value: 'parcial1', label: '1er parcial' },
  { value: 'parcial2', label: '2do parcial' },
  { value: 'parcial3', label: '3er parcial' },
  { value: 'recuperatorio1', label: '1er recuperatorio' },
  { value: 'recuperatorio2', label: '2do recuperatorio' },
  { value: 'recuperatorio3', label: '3er recuperatorio' },
  { value: 'final', label: 'Final' },
] as const

export type TipoExamen = (typeof EXAMENES)[number]['value']

export const MAX_LARGO_PROFESOR = 60

const EXTENSION_POR_MIME: Record<string, string> = {
  'application/pdf': 'pdf',
  'image/jpeg': 'jpg',
  'image/png': 'png',
}

/** Mismo criterio que el backend: sin caracteres que Drive o Windows no aceptan. */
export function limpiarTexto(texto: string, maximo: number) {
  return texto
    .replace(/[\\/:*?"<>|]/g, '')
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maximo)
    .trim()
}

/**
 * Nombre con el que queda el archivo: año - tipo - cuatrimestre - examen - profesor.
 * Lo arma el backend; acá se usa para mostrarlo antes de subir.
 */
export function nombreDelArchivo(datos: {
  anio: number
  tipo: TipoMaterial
  cuatrimestre: Cuatrimestre
  examen?: TipoExamen | ''
  profesor?: string
  mimeType: string
}) {
  const partes: string[] = [
    String(datos.anio),
    TIPOS.find((t) => t.value === datos.tipo)?.label ?? 'Otro',
    CUATRIMESTRES.find((c) => c.value === datos.cuatrimestre)?.label ?? '',
  ]
  if (datos.tipo === 'examen' && datos.examen) {
    partes.push(EXAMENES.find((e) => e.value === datos.examen)?.label ?? '')
  }
  const profesor = limpiarTexto(datos.profesor ?? '', MAX_LARGO_PROFESOR)
  if (profesor) partes.push(`Prof. ${profesor}`)
  return `${partes.filter(Boolean).join(' - ')}.${EXTENSION_POR_MIME[datos.mimeType] ?? 'pdf'}`
}

/** Lo que ve cualquiera en el listado: el enlace se pide aparte, con sesión. */
export interface Archivo {
  clave: string
  nombre: string
  mimeType: string
  tamano: number
  fecha: string
  tipo: TipoMaterial
  anio: number | null
  votos: number
  descargas: number
  /** Nombre abreviado de quien lo subió ("Enzo R."); null si se cargó a mano en Drive. */
  autor: string | null
}

export interface Aportante {
  nombre: string
  archivos: number
  votos: number
  puntos: number
}

export interface Repositorio {
  materias: Materia[]
  ranking: Aportante[]
}

export interface Materia {
  nombre: string
  archivos: Archivo[]
}

export type Rol = 'lector' | 'colaborador' | 'admin' | 'bloqueado'

export interface Usuario {
  email: string
  nombre: string
  rol: Rol
}

/** Rol al que se puede aspirar: el lector pide ser colaborador; el colaborador, admin. */
export type RolPedido = 'colaborador' | 'admin'

/** Último pedido de cambio de rol; solo llega si está pendiente o fue rechazado. */
export interface Solicitud {
  estado: 'pendiente' | 'rechazada'
  fecha: string
  pide: RolPedido
}

export interface UsuarioAdmin {
  email: string
  nombre: string
  rol: Rol
  alta: string | null
  ultimoIngreso: string | null
}

export interface PedidoPendiente {
  email: string
  nombre: string
  curso: string
  motivo: string
  fecha: string
  pide: RolPedido
  rolActual: Rol
}

export function puedeDescargar(rol: Rol) {
  return rol === 'lector' || rol === 'colaborador' || rol === 'admin'
}

export function puedeSubir(rol: Rol) {
  return rol === 'colaborador' || rol === 'admin'
}

type Respuesta<T> = ({ ok: true } & T) | { ok: false; error: string }

const ERROR_CONEXION = 'No se pudo conectar con el repositorio.'

async function fetchRepositorio(url: string): Promise<Repositorio> {
  const res = await fetch(url)
  if (!res.ok) throw new Error(ERROR_CONEXION)
  const data = (await res.json()) as Respuesta<Repositorio>
  if (!data.ok) throw new Error(data.error)
  return { materias: data.materias, ranking: data.ranking ?? [] }
}

/** Listado, votos y ranking vienen juntos; los dos hooks comparten la misma caché. */
export function useRepositorio() {
  return useSWR(APPS_SCRIPT_URL || null, fetchRepositorio, {
    revalidateOnFocus: false,
  })
}

export function useMaterias() {
  const { data, ...resto } = useRepositorio()
  return { ...resto, data: data?.materias }
}

function leerComoBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const resultado = String(reader.result)
      resolve(resultado.slice(resultado.indexOf(',') + 1))
    }
    reader.onerror = () => reject(new Error('No se pudo leer el archivo.'))
    reader.readAsDataURL(file)
  })
}

async function enviar<T>(cuerpo: Record<string, unknown>): Promise<T> {
  let res: Response
  try {
    // text/plain evita el preflight CORS, que Apps Script no responde.
    res = await fetch(APPS_SCRIPT_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(cuerpo),
    })
  } catch {
    throw new Error(ERROR_CONEXION)
  }
  if (!res.ok) throw new Error(ERROR_CONEXION)
  const json = (await res.json()) as Respuesta<T>
  if (!json.ok) throw new Error(json.error)
  return json
}

export async function iniciarSesion(token: string) {
  const datos = await enviar<{
    usuario: Usuario
    solicitud: Solicitud | null
    misVotos?: string[]
    misArchivos?: string[]
  }>({ accion: 'sesion', token })
  return {
    usuario: datos.usuario,
    solicitud: datos.solicitud,
    misVotos: datos.misVotos ?? [],
    misArchivos: datos.misArchivos ?? [],
  }
}

export interface EspacioDrive {
  /** Lo que usa toda la cuenta de Google del proyecto (Drive, Gmail y Fotos). */
  usadoCuenta: number
  /** null si la cuenta no tiene límite. */
  limiteCuenta: number | null
  usadoRepositorio: number
  porMateria: { nombre: string; bytes: number; archivos: number }[]
  masPesados: { clave: string; nombre: string; materia: string; tamano: number; fecha: string }[]
}

export async function adminDatos(token: string) {
  const { usuarios, pendientes, espacio } = await enviar<{
    usuarios: UsuarioAdmin[]
    pendientes: PedidoPendiente[]
    espacio?: EspacioDrive
  }>({ accion: 'admin_datos', token })
  return { usuarios, pendientes, espacio: espacio ?? null }
}

/** Manda el archivo a la papelera de Drive (se puede recuperar desde ahí durante 30 días). */
export async function adminEliminar(token: string, clave: string) {
  await enviar<Record<string, never>>({ accion: 'admin_eliminar', token, clave })
}

/** Cambia el nombre visible; la extensión la mantiene el backend. Devuelve el nombre final. */
export async function adminRenombrar(token: string, clave: string, nombre: string) {
  const { archivo } = await enviar<{ archivo: { nombre: string } }>({
    accion: 'admin_renombrar',
    token,
    clave,
    nombre,
  })
  return archivo.nombre
}

export async function adminCambiarRol(token: string, email: string, rol: Rol) {
  await enviar<{ usuario: { email: string; rol: Rol } }>({ accion: 'admin_rol', token, email, rol })
}

export async function adminResolver(token: string, email: string, decision: 'aprobar' | 'rechazar') {
  await enviar<Record<string, never>>({ accion: 'admin_resolver', token, email, decision })
}

export async function votarArchivo(token: string, clave: string, voto: boolean) {
  return enviar<{ votado: boolean; votos: number }>({ accion: 'votar', token, clave, voto })
}

export async function solicitarColaborador(token: string, curso: string, motivo: string) {
  const { solicitud } = await enviar<{ solicitud: Solicitud }>({
    accion: 'solicitar',
    token,
    curso,
    motivo,
  })
  return solicitud
}

export async function pedirEnlace(token: string, clave: string) {
  const { url } = await enviar<{ url: string }>({ accion: 'enlace', token, clave })
  return url
}

export interface DatosSubida {
  token: string
  materia: string
  tipo: TipoMaterial
  anio: number
  cuatrimestre: Cuatrimestre
  /** Solo para exámenes. */
  examen?: TipoExamen
  profesor?: string
  archivo: File
  website: string
}

/** El nombre original del archivo no se manda: el backend arma uno con los datos elegidos. */
export async function subirMaterial({ archivo, ...campos }: DatosSubida) {
  const data = await leerComoBase64(archivo)
  const { archivo: subido } = await enviar<{ archivo: { id: string; nombre: string; url: string } }>({
    accion: 'subir',
    ...campos,
    mimeType: archivo.type,
    data,
  })
  return subido
}

export function formatearTamano(bytes: number) {
  if (bytes <= 0) return '0 KB'
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
}
