'use client'

import { useId, useRef, useState } from 'react'
import { CheckCircle2, FileUp, Loader2, Lock } from 'lucide-react'
import { BotonGoogle } from '@/components/boton-google'
import { PedidoColaborador } from '@/components/pedido-colaborador'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import {
  CUATRIMESTRES,
  EXAMENES,
  formatearTamano,
  limpiarTexto,
  MAX_BYTES,
  MAX_LARGO_PROFESOR,
  MIME_PERMITIDOS,
  nombreDelArchivo,
  puedeSubir,
  subirMaterial,
  TIPOS,
  useMaterias,
  type Cuatrimestre,
  type TipoExamen,
  type TipoMaterial,
} from '@/lib/repositorio'
import { useSesion } from '@/lib/sesion'

const ANIO_ACTUAL = new Date().getFullYear()
const ANIOS = Array.from({ length: ANIO_ACTUAL - 1999 }, (_, i) => ANIO_ACTUAL - i)

type Estado =
  | { tipo: 'inactivo' }
  | { tipo: 'subiendo' }
  | { tipo: 'error'; mensaje: string }
  | { tipo: 'ok'; nombre: string; url: string }

function validarArchivo(file: File): string | null {
  if (!(MIME_PERMITIDOS as readonly string[]).includes(file.type)) {
    return 'Solo se aceptan archivos PDF, JPG o PNG.'
  }
  if (file.size > MAX_BYTES) return 'El archivo supera los 20 MB.'
  if (file.size === 0) return 'El archivo está vacío.'
  return null
}

const campoClase =
  'h-10 w-full rounded-lg border border-input bg-background px-3 text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-60'
const campoConError = 'border-destructive ring-3 ring-destructive/30'

export function UploadForm() {
  const { estado, usuario } = useSesion()

  if (estado === 'conectado' && usuario && puedeSubir(usuario.rol)) return <FormularioSubida />

  return (
    <MarcoSubida activo={false}>
      {estado === 'cargando' ? (
        <p className="text-sm text-muted-foreground">Verificando tu sesión…</p>
      ) : estado === 'anonimo' || !usuario ? (
        <div className="flex flex-col items-start gap-3">
          <p className="flex items-center gap-2 text-sm font-medium">
            <Lock className="size-4 text-muted-foreground" aria-hidden="true" />
            Iniciá sesión para subir material
          </p>
          <BotonGoogle />
        </div>
      ) : usuario.rol === 'bloqueado' ? (
        <p className="text-sm text-destructive">Tu cuenta no tiene permiso para subir material.</p>
      ) : (
        <PedidoColaborador />
      )}
    </MarcoSubida>
  )
}

function MarcoSubida({ activo, children }: { activo: boolean; children: React.ReactNode }) {
  return (
    <section
      id="subir"
      aria-labelledby="subir-title"
      className="tarjeta flex scroll-mt-24 flex-col gap-5 p-5"
    >
      <div className="flex flex-col gap-1">
        <h2
          id="subir-title"
          className="flex items-center gap-2 font-display text-2xl font-bold uppercase tracking-wide"
        >
          <span className="led" data-on={activo} />
          Subir material
        </h2>
        <p className="text-sm leading-relaxed text-muted-foreground">
          Un archivo por vez: PDF, JPG o PNG de hasta 20 MB. Mejor PDF, que pesa menos. Se guarda
          en el Drive del proyecto con un nombre armado con los datos que elijas.
        </p>
      </div>

      {children}

      <p className="border-t border-border pt-4 text-xs leading-relaxed text-muted-foreground">
        Las subidas quedan registradas con tu mail y los administradores eliminan lo que no
        corresponda. No subas material con datos personales.
      </p>
    </section>
  )
}

function FormularioSubida() {
  const { obtenerToken } = useSesion()
  const { data: materias, mutate } = useMaterias()
  const [archivo, setArchivo] = useState<File | null>(null)
  const [materia, setMateria] = useState('')
  const [tipo, setTipo] = useState<TipoMaterial>('examen')
  const [anio, setAnio] = useState(ANIO_ACTUAL)
  const [cuatrimestre, setCuatrimestre] = useState<Cuatrimestre>(1)
  const [examen, setExamen] = useState<TipoExamen | ''>('')
  const [profesor, setProfesor] = useState('')
  const [estado, setEstado] = useState<Estado>({ tipo: 'inactivo' })
  const [faltante, setFaltante] = useState<'materia' | 'examen' | null>(null)
  const [arrastrando, setArrastrando] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const materiaRef = useRef<HTMLSelectElement>(null)
  const examenRef = useRef<HTMLSelectElement>(null)
  const ids = {
    materia: useId(),
    materiaError: useId(),
    anio: useId(),
    cuatrimestre: useId(),
    examen: useId(),
    examenError: useId(),
    profesor: useId(),
    archivo: useId(),
    ayuda: useId(),
  }
  const subiendo = estado.tipo === 'subiendo'

  function marcarFaltante(campo: 'materia' | 'examen') {
    setFaltante(campo)
    const ref = campo === 'materia' ? materiaRef : examenRef
    ref.current?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    ref.current?.focus({ preventScroll: true })
  }

  function elegirArchivo(file: File | undefined) {
    if (!file || subiendo) return
    if (inputRef.current) inputRef.current.value = ''
    const error = validarArchivo(file)
    if (error) {
      setArchivo(null)
      setEstado({ tipo: 'error', mensaje: error })
      return
    }
    setArchivo(file)
    setEstado({ tipo: 'inactivo' })
    if (!materia) marcarFaltante('materia')
  }

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (!materia) return marcarFaltante('materia')
    if (tipo === 'examen' && !examen) return marcarFaltante('examen')
    if (!archivo) {
      setEstado({ tipo: 'error', mensaje: 'Elegí el archivo que querés subir.' })
      return
    }
    const website = String(new FormData(e.currentTarget).get('website') ?? '')
    setEstado({ tipo: 'subiendo' })
    try {
      const subido = await subirMaterial({
        token: obtenerToken(),
        materia,
        tipo,
        anio,
        cuatrimestre,
        examen: tipo === 'examen' && examen ? examen : undefined,
        profesor: limpiarTexto(profesor, MAX_LARGO_PROFESOR) || undefined,
        archivo,
        website,
      })
      setEstado({ tipo: 'ok', nombre: subido.nombre, url: subido.url })
      // Se conservan materia, año y cuatrimestre: lo habitual es subir varias cosas de la misma cursada.
      setArchivo(null)
      setExamen('')
      mutate()
    } catch (err) {
      setEstado({
        tipo: 'error',
        mensaje: err instanceof Error ? err.message : 'No se pudo subir el archivo.',
      })
    }
  }

  const nombreFinal = archivo
    ? nombreDelArchivo({ anio, tipo, cuatrimestre, examen, profesor, mimeType: archivo.type })
    : null

  return (
    <MarcoSubida activo={subiendo}>
      <form onSubmit={onSubmit} className="flex flex-col gap-4" noValidate>
        <div className="flex flex-col gap-1.5">
          <label htmlFor={ids.materia} className="text-sm font-medium">
            Materia
          </label>
          <select
            ref={materiaRef}
            id={ids.materia}
            required
            disabled={!materias?.length || subiendo}
            value={materia}
            onChange={(e) => {
              setMateria(e.target.value)
              if (faltante === 'materia') setFaltante(null)
            }}
            aria-invalid={faltante === 'materia'}
            aria-describedby={faltante === 'materia' ? ids.materiaError : undefined}
            className={cn(campoClase, faltante === 'materia' && campoConError)}
          >
            <option value="" disabled>
              {materias ? 'Elegí una materia' : 'Cargando materias…'}
            </option>
            {materias?.map((m) => (
              <option key={m.nombre} value={m.nombre}>
                {m.nombre}
              </option>
            ))}
          </select>
          {faltante === 'materia' && (
            <p id={ids.materiaError} role="alert" className="text-sm text-destructive">
              Elegí la materia a la que pertenece el archivo.
            </p>
          )}
        </div>

        <fieldset className="flex flex-col gap-1.5" disabled={subiendo}>
          <legend className="mb-1.5 text-sm font-medium">Tipo</legend>
          <div className="grid grid-cols-3 gap-1 rounded-lg bg-muted p-1">
            {TIPOS.map((t) => (
              <label
                key={t.value}
                className={cn(
                  'cursor-pointer rounded-md py-1.5 text-center text-sm transition-colors has-focus-visible:ring-3 has-focus-visible:ring-ring/50',
                  tipo === t.value
                    ? 'bg-card font-medium text-foreground shadow-sm'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                <input
                  type="radio"
                  name="tipo"
                  value={t.value}
                  checked={tipo === t.value}
                  onChange={() => {
                    setTipo(t.value)
                    if (faltante === 'examen') setFaltante(null)
                  }}
                  className="sr-only"
                />
                {t.label}
              </label>
            ))}
          </div>
        </fieldset>

        <div className="grid grid-cols-2 gap-3">
          <div className="flex flex-col gap-1.5">
            <label htmlFor={ids.anio} className="text-sm font-medium">
              Año
            </label>
            <select
              id={ids.anio}
              value={anio}
              disabled={subiendo}
              onChange={(e) => setAnio(Number(e.target.value))}
              className={campoClase}
            >
              {ANIOS.map((a) => (
                <option key={a} value={a}>
                  {a}
                </option>
              ))}
            </select>
          </div>
          <div className="flex flex-col gap-1.5">
            <label htmlFor={ids.cuatrimestre} className="text-sm font-medium">
              Cuatrimestre
            </label>
            <select
              id={ids.cuatrimestre}
              value={cuatrimestre}
              disabled={subiendo}
              onChange={(e) => setCuatrimestre(Number(e.target.value) as Cuatrimestre)}
              className={campoClase}
            >
              {CUATRIMESTRES.map((c) => (
                <option key={c.value} value={c.value}>
                  {c.corto}
                </option>
              ))}
            </select>
          </div>
        </div>

        {tipo === 'examen' && (
          <div className="flex flex-col gap-1.5">
            <label htmlFor={ids.examen} className="text-sm font-medium">
              ¿Qué examen es?
            </label>
            <select
              ref={examenRef}
              id={ids.examen}
              value={examen}
              disabled={subiendo}
              onChange={(e) => {
                setExamen(e.target.value as TipoExamen)
                if (faltante === 'examen') setFaltante(null)
              }}
              aria-invalid={faltante === 'examen'}
              aria-describedby={faltante === 'examen' ? ids.examenError : undefined}
              className={cn(campoClase, faltante === 'examen' && campoConError)}
            >
              <option value="" disabled>
                Elegí el examen
              </option>
              {EXAMENES.map((x) => (
                <option key={x.value} value={x.value}>
                  {x.label}
                </option>
              ))}
            </select>
            {faltante === 'examen' && (
              <p id={ids.examenError} role="alert" className="text-sm text-destructive">
                Elegí si es un parcial, un recuperatorio o un final.
              </p>
            )}
          </div>
        )}

        <div className="flex flex-col gap-1.5">
          <label htmlFor={ids.profesor} className="text-sm font-medium">
            Profesor <span className="font-normal text-muted-foreground">(opcional)</span>
          </label>
          <input
            id={ids.profesor}
            value={profesor}
            disabled={subiendo}
            onChange={(e) => setProfesor(e.target.value)}
            maxLength={MAX_LARGO_PROFESOR}
            placeholder="Ej.: Pérez"
            autoComplete="off"
            className={campoClase}
          />
        </div>

        <div className="flex flex-col gap-1.5">
          <label htmlFor={ids.archivo} className="text-sm font-medium">
            Archivo
          </label>
          <div
            onDragOver={(e) => {
              e.preventDefault()
              setArrastrando(true)
            }}
            onDragLeave={() => setArrastrando(false)}
            onDrop={(e) => {
              e.preventDefault()
              setArrastrando(false)
              elegirArchivo(e.dataTransfer.files[0])
            }}
            className={cn(
              'relative flex flex-col items-center gap-2 rounded-lg border-2 border-dashed px-4 py-6 text-center transition-colors has-focus-visible:ring-3 has-focus-visible:ring-ring/50',
              arrastrando
                ? 'border-primary bg-primary/10'
                : 'border-primary/30 bg-background/40 hover:border-primary/60',
            )}
          >
            <FileUp className="size-6 text-muted-foreground" aria-hidden="true" />
            {archivo ? (
              <p className="flex max-w-full flex-col text-sm">
                <span className="truncate font-medium">{archivo.name}</span>
                <span className="text-xs text-muted-foreground tabular-nums">
                  {formatearTamano(archivo.size)} · tocá para cambiarlo
                </span>
              </p>
            ) : (
              <p id={ids.ayuda} className="text-sm leading-relaxed text-muted-foreground">
                <span className="font-medium text-primary">Elegí un archivo</span> o arrastralo acá
              </p>
            )}
            <input
              ref={inputRef}
              id={ids.archivo}
              type="file"
              disabled={subiendo}
              accept="application/pdf,image/jpeg,image/png"
              aria-describedby={ids.ayuda}
              onChange={(e) => elegirArchivo(e.target.files?.[0])}
              className="absolute inset-0 cursor-pointer opacity-0"
            />
          </div>
        </div>

        {nombreFinal && (
          <div className="rounded-lg border border-border bg-muted/40 px-3 py-2 text-sm">
            <p className="text-xs text-muted-foreground">Se va a guardar como</p>
            <p className="font-medium break-words">{nombreFinal}</p>
          </div>
        )}

        <div aria-hidden="true" className="hidden">
          <label>
            No completar
            <input type="text" name="website" tabIndex={-1} autoComplete="off" />
          </label>
        </div>

        <Button
          type="submit"
          size="lg"
          disabled={subiendo || !materias?.length || !archivo}
          className="h-11 rounded-full font-display text-base font-semibold uppercase tracking-wider"
        >
          {subiendo ? (
            <>
              <Loader2 className="animate-spin" aria-hidden="true" />
              Subiendo…
            </>
          ) : (
            'Subir'
          )}
        </Button>

        <div aria-live="polite" className="text-sm leading-relaxed">
          {estado.tipo === 'error' && <p className="text-destructive">{estado.mensaje}</p>}
          {estado.tipo === 'ok' && (
            <p className="flex items-start gap-2">
              <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-emerald-500" aria-hidden="true" />
              <span>
                Listo, se subió <span className="font-medium">{estado.nombre}</span>. Gracias por
                compartir.{' '}
                <a
                  href={estado.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="font-medium text-primary underline-offset-4 hover:underline"
                >
                  Ver archivo
                </a>
              </span>
            </p>
          )}
        </div>
      </form>
    </MarcoSubida>
  )
}
