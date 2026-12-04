/*
 * COPIA DE RESPALDO del backend que corre en Apps Script.
 * Antes de pegarla en script.google.com, completá en CONFIG los IDs de la
 * carpeta raíz y de la planilla y el mail del primer admin (acá están como
 * PEGAR_ACA_... porque este repositorio es público).
 * Si cambiás el código en Apps Script, actualizá también esta copia.
 */

/**
 * Repositorio de material de estudio — Ingeniería de Sonido (UNTREF)
 * Backend en Google Apps Script publicado como Web App.
 *
 *   GET  <url>  → lista materias, archivos (sin enlaces), votos, descargas y
 *                 el ranking de aportantes; es público
 *   POST <url>  → cuerpo JSON en text/plain con un campo "accion":
 *       "sesion"    → valida el login de Google y devuelve el usuario, su rol
 *                     y su pedido para ser colaborador, si tiene uno
 *       "enlace"    → devuelve el enlace de un archivo (requiere sesión)
 *       "solicitar" → el lector pide ser colaborador y el colaborador pide ser
 *                     admin; avisa por mail a los admins
 *       "admin_datos" / "admin_rol" / "admin_resolver" / "admin_eliminar" /
 *       "admin_renombrar" → panel de admin
 *       "votar"     → marca o desmarca "Me sirvió" en un archivo
 *       "subir"     → sube un archivo (requiere rol colaborador o admin)
 */

var CONFIG = {
  ROOT_FOLDER_ID: 'PEGAR_ACA_EL_ID_DE_LA_CARPETA_RAIZ',
  SHEET_ID: 'PEGAR_ACA_EL_ID_DE_LA_PLANILLA',
  GOOGLE_CLIENT_ID: '484093641490-tkf70gnv1st0bav8t5fuc96pb5mm5re9.apps.googleusercontent.com',
  // Solo se usa la primera vez que cada uno inicia sesión; después manda la hoja "Usuarios".
  ADMINS_INICIALES: ['PEGAR_ACA_EL_MAIL_DEL_PRIMER_ADMIN'],
  URL_WEB: 'https://material-sonido-untref.github.io',
  MAX_BYTES: 20 * 1024 * 1024,
  MAX_SUBIDAS_POR_HORA: 60,
  MAX_SUBIDAS_POR_HORA_POR_USUARIO: 20,
  CACHE_SEGUNDOS: 300
};

var CLAVE_CACHE_LISTADO = 'listado_v3';
var NOMBRE_HOJA_USUARIOS = 'Usuarios';
var ENCABEZADOS_USUARIOS = ['Email', 'Nombre', 'Rol', 'Alta', 'Último ingreso'];
var NOMBRE_HOJA_SOLICITUDES = 'Solicitudes';
var ENCABEZADOS_SOLICITUDES = ['Fecha', 'Email', 'Nombre', 'Curso', 'Motivo', 'Estado', 'Pide', 'Resuelto por'];
var MAX_LARGO_CURSO = 80;
var MAX_LARGO_MOTIVO = 500;
var MIN_LARGO_MOTIVO = 10;
var NOMBRE_HOJA_VOTOS = 'Votos';
var ENCABEZADOS_VOTOS = ['Fecha', 'Email', 'Archivo'];
var NOMBRE_HOJA_ELIMINADOS = 'Eliminados';
var ENCABEZADOS_ELIMINADOS = ['Fecha', 'Archivo', 'Materia', 'Bytes', 'ID', 'Eliminado por'];
var NOMBRE_HOJA_RENOMBRADOS = 'Renombrados';
var ENCABEZADOS_RENOMBRADOS = ['Fecha', 'Antes', 'Después', 'Materia', 'ID', 'Cambiado por'];
var CANTIDAD_MAS_PESADOS = 10;
var NOMBRE_HOJA_DESCARGAS = 'Descargas';
var ENCABEZADOS_DESCARGAS = ['Fecha', 'Email', 'Archivo'];
var CLAVE_CACHE_ESTADISTICAS = 'estadisticas_v2';
var PUNTOS_POR_ARCHIVO = 3;
var PUNTOS_POR_VOTO = 1;
var TAMANO_RANKING = 10;
// Columnas (base 0) de la hoja de registro de subidas.
var COLUMNA_REGISTRO_ID = 6;
var COLUMNA_REGISTRO_USUARIO = 8;
var ANIO_MINIMO = 1990;
var MAX_LARGO_PROFESOR = 60;
var MAX_LARGO_NOMBRE_ARCHIVO = 150;

var TIPOS_VALIDOS = ['examen', 'apunte', 'otro'];
var ROLES_VALIDOS = ['lector', 'colaborador', 'admin', 'bloqueado'];

// Tienen que coincidir con los de la web (lib/repositorio.ts), que arma la vista previa del nombre.
var NOMBRES_CUATRIMESTRE = { 1: '1er cuatrimestre', 2: '2do cuatrimestre' };
var NOMBRES_EXAMEN = {
  parcial1: '1er parcial',
  parcial2: '2do parcial',
  parcial3: '3er parcial',
  recuperatorio1: '1er recuperatorio',
  recuperatorio2: '2do recuperatorio',
  recuperatorio3: '3er recuperatorio',
  final: 'Final'
};

var EXTENSIONES_POR_MIME = {
  'application/pdf': 'pdf',
  'image/jpeg': 'jpg',
  'image/png': 'png'
};

var FIRMAS_POR_MIME = {
  'application/pdf': [0x25, 0x50, 0x44, 0x46],
  'image/png': [0x89, 0x50, 0x4e, 0x47],
  'image/jpeg': [0xff, 0xd8, 0xff]
};

var MENSAJE_ERROR_GENERICO = 'Algo salió mal. Probá de nuevo en unos minutos.';
var MENSAJE_SESION_VENCIDA = 'Tu sesión venció. Volvé a iniciar sesión con Google.';

/**
 * Error con un mensaje pensado para mostrarse tal cual al alumno.
 * Cualquier otro error se reemplaza por MENSAJE_ERROR_GENERICO.
 */
function ErrorParaUsuario(mensaje) {
  this.name = 'ErrorParaUsuario';
  this.message = mensaje;
}
ErrorParaUsuario.prototype = Object.create(Error.prototype);
ErrorParaUsuario.prototype.constructor = ErrorParaUsuario;

function fallar(mensaje) {
  throw new ErrorParaUsuario(mensaje);
}

// ─────────────────────────── Puntos de entrada ───────────────────────────

function doGet() {
  try {
    var materias = obtenerListado();
    var estadisticas = obtenerEstadisticas();
    return responderJson({
      ok: true,
      materias: listadoPublico(materias, estadisticas),
      ranking: armarRanking(materias, estadisticas)
    });
  } catch (err) {
    return responderError(err);
  }
}

function doPost(e) {
  try {
    var pedido = leerPedido(e);
    return responderJson(atenderAccion(pedido));
  } catch (err) {
    return responderError(err);
  }
}

function atenderAccion(pedido) {
  switch (pedido.accion || 'subir') {
    case 'sesion':
      var conectado = registrarIngreso(verificarTokenGoogle(pedido.token));
      return {
        ok: true,
        usuario: conectado,
        solicitud: solicitudVisible(conectado),
        misVotos: clavesVotadasPor(conectado.email),
        misArchivos: clavesSubidasPor(conectado.email)
      };
    case 'admin_datos':
      exigirAdmin(pedido.token);
      return datosParaAdmin();
    case 'admin_rol':
      return cambiarRol(exigirAdmin(pedido.token), pedido);
    case 'admin_eliminar':
      return eliminarArchivo(exigirAdmin(pedido.token), pedido.clave);
    case 'admin_renombrar':
      return renombrarArchivo(exigirAdmin(pedido.token), pedido);
    case 'admin_resolver':
      return resolverSolicitud(exigirAdmin(pedido.token), pedido);
    case 'solicitar':
      return { ok: true, solicitud: crearSolicitud(usuarioActual(pedido.token), pedido) };
    case 'enlace':
      var lector = exigirPermiso(usuarioActual(pedido.token), puedeDescargar,
        'Tu cuenta no tiene acceso a las descargas.');
      var archivo = buscarArchivoPorClave(pedido.clave);
      registrarDescarga(lector, archivo.clave);
      return { ok: true, url: archivo.url };
    case 'votar':
      var votante = exigirPermiso(usuarioActual(pedido.token), puedeDescargar,
        'Tu cuenta no puede votar.');
      return votar(votante, pedido.clave, pedido.voto === true);
    case 'subir':
      var usuario = exigirPermiso(usuarioActual(pedido.token), puedeSubir,
        'Para subir material necesitás ser colaborador. Pedile a un admin que te habilite.');
      return { ok: true, archivo: procesarSubida(pedido, usuario) };
    default:
      fallar('Solicitud inválida.');
  }
}

// ─────────────────────────────── Respuestas ───────────────────────────────

function responderJson(objeto) {
  return ContentService
    .createTextOutput(JSON.stringify(objeto))
    .setMimeType(ContentService.MimeType.JSON);
}

function responderError(err) {
  if (err instanceof ErrorParaUsuario) {
    return responderJson({ ok: false, error: err.message });
  }
  // El detalle real queda solo en el registro de ejecuciones del dueño.
  console.error(err && err.stack ? err.stack : err);
  return responderJson({ ok: false, error: MENSAJE_ERROR_GENERICO });
}

// ─────────────────────────────── Sesión ───────────────────────────────

/**
 * Valida con Google el token de "Iniciar sesión con Google" que manda la web.
 * Sin esto cualquiera podría escribir el mail de otro en el pedido.
 */
function verificarTokenGoogle(token) {
  if (typeof token !== 'string' || token === '') {
    fallar('Iniciá sesión con Google para continuar.');
  }
  var cache = CacheService.getScriptCache();
  var claveCache = 'token_' + hashHex(token);
  var enCache = cache.get(claveCache);
  if (enCache) return JSON.parse(enCache);

  var respuesta = UrlFetchApp.fetch(
    'https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(token),
    { muteHttpExceptions: true }
  );
  if (respuesta.getResponseCode() !== 200) fallar(MENSAJE_SESION_VENCIDA);

  var datos = JSON.parse(respuesta.getContentText());
  var segundosRestantes = Number(datos.exp) - Math.floor(Date.now() / 1000);
  var emisorValido = datos.iss === 'accounts.google.com' || datos.iss === 'https://accounts.google.com';
  if (datos.aud !== CONFIG.GOOGLE_CLIENT_ID || !emisorValido) fallar('Sesión inválida.');
  if (String(datos.email_verified) !== 'true' || !datos.email) fallar('Tu cuenta de Google no tiene un mail verificado.');
  if (!(segundosRestantes > 0)) fallar(MENSAJE_SESION_VENCIDA);

  var identidad = { email: String(datos.email).toLowerCase(), nombre: String(datos.name || '') };
  guardarEnCache(cache, claveCache, JSON.stringify(identidad), Math.min(segundosRestantes, 21600));
  return identidad;
}

function usuarioActual(token) {
  var identidad = verificarTokenGoogle(token);
  return buscarUsuario(identidad.email) || registrarIngreso(identidad);
}

function exigirPermiso(usuario, tienePermiso, mensaje) {
  if (!tienePermiso(usuario.rol)) fallar(mensaje);
  return usuario;
}

function puedeDescargar(rol) {
  return rol === 'lector' || rol === 'colaborador' || rol === 'admin';
}

function puedeSubir(rol) {
  return rol === 'colaborador' || rol === 'admin';
}

// ─────────────────────────────── Usuarios ───────────────────────────────

function obtenerHojaUsuarios() {
  return obtenerHoja(NOMBRE_HOJA_USUARIOS, ENCABEZADOS_USUARIOS);
}

function obtenerHoja(nombre, encabezados) {
  var planilla = SpreadsheetApp.openById(CONFIG.SHEET_ID);
  var hoja = planilla.getSheetByName(nombre);
  if (!hoja) {
    hoja = planilla.insertSheet(nombre);
    hoja.appendRow(encabezados);
    hoja.setFrozenRows(1);
  }
  return hoja;
}

function emailsDeAdmins() {
  var filas = obtenerHojaUsuarios().getDataRange().getValues();
  var emails = [];
  for (var i = 1; i < filas.length; i++) {
    if (normalizarRol(filas[i][2]) === 'admin') emails.push(String(filas[i][0]).trim().toLowerCase());
  }
  return emails;
}

function buscarUsuario(email) {
  var filas = obtenerHojaUsuarios().getDataRange().getValues();
  for (var i = 1; i < filas.length; i++) {
    if (String(filas[i][0]).trim().toLowerCase() === email) {
      return {
        fila: i + 1,
        email: email,
        nombre: String(filas[i][1] || ''),
        rol: normalizarRol(filas[i][2])
      };
    }
  }
  return null;
}

/**
 * Los roles se cambian a mano en la hoja; se toleran mayúsculas y espacios,
 * y cualquier valor desconocido cuenta como lector.
 */
function normalizarRol(valor) {
  var rol = String(valor || '').trim().toLowerCase();
  return ROLES_VALIDOS.indexOf(rol) !== -1 ? rol : 'lector';
}

function registrarIngreso(identidad) {
  return conLock(function () {
    var hoja = obtenerHojaUsuarios();
    var usuario = buscarUsuario(identidad.email);
    var ahora = new Date();
    if (usuario) {
      hoja.getRange(usuario.fila, 5).setValue(ahora);
      return { email: usuario.email, nombre: usuario.nombre || identidad.nombre, rol: usuario.rol };
    }
    var rol = esAdminInicial(identidad.email) ? 'admin' : 'lector';
    hoja.appendRow([
      textoSeguroParaPlanilla(identidad.email),
      textoSeguroParaPlanilla(identidad.nombre),
      rol,
      ahora,
      ahora
    ]);
    return { email: identidad.email, nombre: identidad.nombre, rol: rol };
  });
}

function esAdminInicial(email) {
  return CONFIG.ADMINS_INICIALES.some(function (admin) {
    return String(admin).trim().toLowerCase() === email;
  });
}

// ──────────────────────── Pedidos para cambiar de rol ────────────────────────

/** A qué rol puede aspirar cada uno: el lector pide subir, el colaborador pide administrar. */
var ROL_QUE_PUEDE_PEDIR = { lector: 'colaborador', colaborador: 'admin' };
var JERARQUIA_ROLES = { bloqueado: 0, lector: 1, colaborador: 2, admin: 3 };

// Columnas (base 0) de la hoja "Solicitudes".
var COL_SOLICITUD_FECHA = 0;
var COL_SOLICITUD_EMAIL = 1;
var COL_SOLICITUD_NOMBRE = 2;
var COL_SOLICITUD_CURSO = 3;
var COL_SOLICITUD_MOTIVO = 4;
var COL_SOLICITUD_ESTADO = 5;
var COL_SOLICITUD_PIDE = 6;
var COL_SOLICITUD_RESUELTO_POR = 7;

/**
 * La hoja pudo crearse con menos columnas (antes no existían "Pide" ni
 * "Resuelto por"); se completan los encabezados sin tocar los datos.
 */
function obtenerHojaSolicitudes() {
  var hoja = obtenerHoja(NOMBRE_HOJA_SOLICITUDES, ENCABEZADOS_SOLICITUDES);
  var encabezados = hoja.getRange(1, 1, 1, ENCABEZADOS_SOLICITUDES.length).getValues()[0];
  if (String(encabezados[ENCABEZADOS_SOLICITUDES.length - 1]) !== ENCABEZADOS_SOLICITUDES[ENCABEZADOS_SOLICITUDES.length - 1]) {
    hoja.getRange(1, 1, 1, ENCABEZADOS_SOLICITUDES.length).setValues([ENCABEZADOS_SOLICITUDES]);
  }
  return hoja;
}

/** Los pedidos viejos no tienen "Pide": todos eran para ser colaborador. */
function rolPedidoEn(fila) {
  return String(fila[COL_SOLICITUD_PIDE] || '').trim().toLowerCase() === 'admin' ? 'admin' : 'colaborador';
}

function leerSolicitud(fila, numeroDeFila) {
  var fecha = fila[COL_SOLICITUD_FECHA];
  return {
    fila: numeroDeFila,
    fecha: fecha instanceof Date ? fecha.toISOString() : String(fecha),
    email: String(fila[COL_SOLICITUD_EMAIL]).trim().toLowerCase(),
    nombre: String(fila[COL_SOLICITUD_NOMBRE] || '').replace(/^'/, ''),
    curso: String(fila[COL_SOLICITUD_CURSO] || '').replace(/^'/, ''),
    motivo: String(fila[COL_SOLICITUD_MOTIVO] || '').replace(/^'/, ''),
    estado: String(fila[COL_SOLICITUD_ESTADO] || '').trim().toLowerCase(),
    pide: rolPedidoEn(fila)
  };
}

function buscarUltimaSolicitud(email, pide) {
  var filas = obtenerHojaSolicitudes().getDataRange().getValues();
  for (var i = filas.length - 1; i >= 1; i--) {
    var solicitud = leerSolicitud(filas[i], i + 1);
    if (solicitud.email === email && (!pide || solicitud.pide === pide)) return solicitud;
  }
  return null;
}

/**
 * Último pedido que le sirve ver a la persona: el del rol al que puede
 * aspirar ahora. Uno aprobado ya se refleja en el rol, no acá.
 */
function solicitudVisible(usuario) {
  var pide = ROL_QUE_PUEDE_PEDIR[usuario.rol];
  if (!pide) return null;
  var ultima = buscarUltimaSolicitud(usuario.email, pide);
  if (!ultima || (ultima.estado !== 'pendiente' && ultima.estado !== 'rechazada')) return null;
  return { estado: ultima.estado, fecha: ultima.fecha, pide: pide };
}

function crearSolicitud(usuario, pedido) {
  var pide = ROL_QUE_PUEDE_PEDIR[usuario.rol];
  if (!pide) fallar(usuario.rol === 'admin' ? 'Ya sos admin.' : 'Tu cuenta no puede hacer pedidos.');
  var curso = limpiarTextoLibre(pedido.curso, MAX_LARGO_CURSO).replace(/\n/g, ' ');
  var motivo = limpiarTextoLibre(pedido.motivo, MAX_LARGO_MOTIVO);
  if (!curso) fallar('Contanos qué año o comisión cursás.');
  if (motivo.length < MIN_LARGO_MOTIVO) {
    fallar(pide === 'admin'
      ? 'Contanos en una frase por qué querés ser admin.'
      : 'Contanos en una frase qué material querés subir.');
  }

  var solicitud = conLock(function () {
    var ultima = buscarUltimaSolicitud(usuario.email, pide);
    if (ultima && ultima.estado === 'pendiente') fallar('Ya tenés un pedido pendiente. Esperá a que un admin lo revise.');
    var ahora = new Date();
    obtenerHojaSolicitudes().appendRow([
      ahora,
      textoSeguroParaPlanilla(usuario.email),
      textoSeguroParaPlanilla(usuario.nombre),
      textoSeguroParaPlanilla(curso),
      textoSeguroParaPlanilla(motivo),
      'pendiente',
      pide,
      ''
    ]);
    return { estado: 'pendiente', fecha: ahora.toISOString(), pide: pide };
  });

  avisarAdmins(usuario, curso, motivo, pide);
  return solicitud;
}

/** Saca caracteres de control y espacios de más, y corta en el largo máximo. */
function limpiarTextoLibre(valor, maximo) {
  return String(valor || '')
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{2,}/g, '\n')
    .trim()
    .slice(0, maximo)
    .trim();
}

// El pedido ya quedó guardado: si el mail falla, el admin lo ve igual en el panel.
function avisarAdmins(usuario, curso, motivo, pide) {
  try {
    var admins = emailsDeAdmins();
    if (!admins.length) return;
    var quien = usuario.nombre ? usuario.nombre + ' (' + usuario.email + ')' : usuario.email;
    var queQuiere = pide === 'admin' ? 'ser admin' : 'subir material (ser colaborador)';
    MailApp.sendEmail({
      to: admins.join(','),
      replyTo: usuario.email,
      name: 'Material Ingeniería de Sonido',
      subject: 'Pedido para ser ' + pide + ': ' + quien.replace(/[\r\n]+/g, ' '),
      body: [
        quien + ' pidió ' + queQuiere + '.',
        '',
        'Curso: ' + curso,
        'Motivo: ' + motivo,
        '',
        'Aprobalo o rechazalo desde el panel de admin:',
        CONFIG.URL_WEB + '/admin/',
        '',
        'Si respondés este mail, la respuesta le llega directamente a quien lo pidió.'
      ].join('\n')
    });
  } catch (err) {
    console.error('No se pudo avisar a los admins: ' + err);
  }
}

function avisarResultado(email, nombre, pide, aprobado) {
  try {
    var saludo = nombre ? 'Hola, ' + nombre.split(/\s+/)[0] + ':' : 'Hola:';
    var detalle = aprobado
      ? (pide === 'admin'
        ? 'Tu pedido para ser admin fue aprobado. Ya podés entrar al panel de admin para aprobar pedidos y administrar usuarios.'
        : 'Tu pedido fue aprobado: ya podés subir material. Recargá la página para ver el formulario.')
      : 'Tu pedido para ser ' + pide + ' no fue aprobado. Si querés, podés volver a pedirlo contando un poco más.';
    MailApp.sendEmail({
      to: email,
      name: 'Material Ingeniería de Sonido',
      subject: aprobado ? 'Tu pedido fue aprobado' : 'Tu pedido no fue aprobado',
      body: [saludo, '', detalle, '', CONFIG.URL_WEB].join('\n')
    });
  } catch (err) {
    console.error('No se pudo avisar el resultado a ' + email + ': ' + err);
  }
}

// ─────────────────────────────── Panel de admin ───────────────────────────────

function exigirAdmin(token) {
  return exigirPermiso(usuarioActual(token), function (rol) { return rol === 'admin'; },
    'Solo los admins pueden hacer esto.');
}

function fechaIso(valor) {
  return valor instanceof Date ? valor.toISOString() : (valor ? String(valor) : null);
}

function datosParaAdmin() {
  var usuarios = obtenerHojaUsuarios().getDataRange().getValues().slice(1)
    .filter(function (fila) { return String(fila[0]).trim(); })
    .map(function (fila) {
      return {
        email: String(fila[0]).trim().toLowerCase(),
        nombre: String(fila[1] || '').replace(/^'/, ''),
        rol: normalizarRol(fila[2]),
        alta: fechaIso(fila[3]),
        ultimoIngreso: fechaIso(fila[4])
      };
    });
  var rolPorEmail = {};
  usuarios.forEach(function (u) { rolPorEmail[u.email] = u.rol; });

  // Si alguien ya tiene el rol que pidió (por ejemplo, se lo cambiaron a mano
  // en la planilla), su pedido deja de estar pendiente.
  var pendientes = obtenerHojaSolicitudes().getDataRange().getValues()
    .map(function (fila, i) { return i === 0 ? null : leerSolicitud(fila, i + 1); })
    .filter(function (s) {
      return s && s.estado === 'pendiente' &&
        (JERARQUIA_ROLES[rolPorEmail[s.email]] || 0) < JERARQUIA_ROLES[s.pide];
    })
    .map(function (s) {
      return {
        email: s.email, nombre: s.nombre, curso: s.curso, motivo: s.motivo,
        fecha: s.fecha, pide: s.pide, rolActual: rolPorEmail[s.email] || 'lector'
      };
    });

  return { ok: true, usuarios: usuarios, pendientes: pendientes, espacio: resumenDeEspacio() };
}

/**
 * El espacio de la cuenta (15 GB gratis) lo comparten Drive, Gmail y Fotos:
 * se muestra el total de la cuenta y, aparte, lo que ocupa el repositorio.
 */
function resumenDeEspacio() {
  var materias = obtenerListado();
  var todos = [];
  var porMateria = materias.map(function (materia) {
    var bytes = 0;
    materia.archivos.forEach(function (archivo) {
      bytes += archivo.tamano;
      todos.push({ clave: archivo.clave, nombre: archivo.nombre, materia: materia.nombre,
        tamano: archivo.tamano, fecha: archivo.fecha });
    });
    return { nombre: materia.nombre, bytes: bytes, archivos: materia.archivos.length };
  }).sort(function (a, b) { return b.bytes - a.bytes; });

  var limite = DriveApp.getStorageLimit();
  return {
    usadoCuenta: DriveApp.getStorageUsed(),
    // Una cuenta sin límite informa 0 o un número negativo.
    limiteCuenta: limite > 0 ? limite : null,
    usadoRepositorio: porMateria.reduce(function (total, m) { return total + m.bytes; }, 0),
    porMateria: porMateria,
    masPesados: todos.sort(function (a, b) { return b.tamano - a.tamano; }).slice(0, CANTIDAD_MAS_PESADOS)
  };
}

/**
 * Va a la papelera de Drive, no se borra para siempre: se puede recuperar
 * desde Drive durante 30 días. Mientras tanto sigue ocupando espacio.
 */
function eliminarArchivo(admin, clave) {
  var encontrado = buscarArchivoYMateria(clave);
  var archivo = encontrado.archivo;
  conLock(function () {
    DriveApp.getFileById(archivo.id).setTrashed(true);
    obtenerHoja(NOMBRE_HOJA_ELIMINADOS, ENCABEZADOS_ELIMINADOS).appendRow([
      new Date(),
      textoSeguroParaPlanilla(archivo.nombre),
      textoSeguroParaPlanilla(encontrado.materia),
      archivo.tamano,
      archivo.id,
      textoSeguroParaPlanilla(admin.email)
    ]);
    CacheService.getScriptCache().removeAll([CLAVE_CACHE_LISTADO, CLAVE_CACHE_ESTADISTICAS]);
  });
  return { ok: true };
}

/**
 * Cambia el nombre visible del archivo. La extensión no se toca (la decide el
 * tipo real del archivo), así un PDF no puede terminar llamándose ".jpg".
 */
function renombrarArchivo(admin, pedido) {
  var encontrado = buscarArchivoYMateria(pedido.clave);
  var archivo = encontrado.archivo;
  var extension = EXTENSIONES_POR_MIME[archivo.mimeType] ||
    (/\.([^.]+)$/.exec(archivo.nombre) || [])[1] || '';
  var base = limpiarTextoDeArchivo(pedido.nombre, MAX_LARGO_NOMBRE_ARCHIVO);
  // Si escribieron la extensión a mano, no se duplica.
  if (extension && base.toLowerCase().slice(-(extension.length + 1)) === '.' + extension) {
    base = base.slice(0, -(extension.length + 1)).trim();
  }
  if (!base) fallar('El nombre no puede quedar vacío.');
  var nombreNuevo = extension ? base + '.' + extension : base;
  if (nombreNuevo === archivo.nombre) return { ok: true, archivo: { nombre: nombreNuevo } };

  conLock(function () {
    DriveApp.getFileById(archivo.id).setName(nombreNuevo);
    obtenerHoja(NOMBRE_HOJA_RENOMBRADOS, ENCABEZADOS_RENOMBRADOS).appendRow([
      new Date(),
      textoSeguroParaPlanilla(archivo.nombre),
      textoSeguroParaPlanilla(nombreNuevo),
      textoSeguroParaPlanilla(encontrado.materia),
      archivo.id,
      textoSeguroParaPlanilla(admin.email)
    ]);
    CacheService.getScriptCache().removeAll([CLAVE_CACHE_LISTADO, CLAVE_CACHE_ESTADISTICAS]);
  });
  return { ok: true, archivo: { nombre: nombreNuevo } };
}

function marcarSolicitudes(email, filtro, estado, admin) {
  var hoja = obtenerHojaSolicitudes();
  var filas = hoja.getDataRange().getValues();
  for (var i = 1; i < filas.length; i++) {
    var s = leerSolicitud(filas[i], i + 1);
    if (s.email === email && s.estado === 'pendiente' && filtro(s)) {
      hoja.getRange(s.fila, COL_SOLICITUD_ESTADO + 1).setValue(estado);
      hoja.getRange(s.fila, COL_SOLICITUD_RESUELTO_POR + 1).setValue(textoSeguroParaPlanilla(admin.email));
    }
  }
}

function cambiarRol(admin, pedido) {
  var email = String(pedido.email || '').trim().toLowerCase();
  var rol = String(pedido.rol || '').trim().toLowerCase();
  if (ROLES_VALIDOS.indexOf(rol) === -1) fallar('Ese rol no existe.');
  // Así nunca se puede quedar la web sin admins por un error propio.
  if (email === admin.email) fallar('No podés cambiar tu propio rol. Pedíselo a otro admin.');

  conLock(function () {
    var usuario = buscarUsuario(email);
    if (!usuario) fallar('Esa persona todavía no inició sesión en la web.');
    obtenerHojaUsuarios().getRange(usuario.fila, 3).setValue(rol);
    marcarSolicitudes(email, function (s) {
      return JERARQUIA_ROLES[s.pide] <= JERARQUIA_ROLES[rol];
    }, 'aprobada', admin);
  });
  return { ok: true, usuario: { email: email, rol: rol } };
}

function resolverSolicitud(admin, pedido) {
  var email = String(pedido.email || '').trim().toLowerCase();
  var aprobar = pedido.decision === 'aprobar';
  if (!aprobar && pedido.decision !== 'rechazar') fallar('Solicitud inválida.');

  var resultado = conLock(function () {
    var solicitud = buscarUltimaSolicitud(email);
    if (!solicitud || solicitud.estado !== 'pendiente') fallar('Ese pedido ya fue resuelto.');
    var usuario = buscarUsuario(email);
    if (!usuario) fallar('Esa persona todavía no inició sesión en la web.');
    if (aprobar && JERARQUIA_ROLES[usuario.rol] < JERARQUIA_ROLES[solicitud.pide]) {
      obtenerHojaUsuarios().getRange(usuario.fila, 3).setValue(solicitud.pide);
    }
    marcarSolicitudes(email, function (s) { return s.pide === solicitud.pide; },
      aprobar ? 'aprobada' : 'rechazada', admin);
    return { nombre: solicitud.nombre, pide: solicitud.pide };
  });

  avisarResultado(email, resultado.nombre, resultado.pide, aprobar);
  return { ok: true };
}

// ─────────────────────── Votos, descargas y ranking ───────────────────────

/**
 * Cuenta votos y descargas y averigua quién subió cada archivo. Se guarda en
 * caché aparte del listado: cambia con cada voto, el listado no.
 */
function obtenerEstadisticas() {
  var cache = CacheService.getScriptCache();
  var enCache = leerDeCacheGrande(cache, CLAVE_CACHE_ESTADISTICAS);
  if (enCache) return JSON.parse(enCache);

  var estadisticas = {
    votosPorClave: contarPorArchivo(filasDe(NOMBRE_HOJA_VOTOS, ENCABEZADOS_VOTOS)),
    descargasPorClave: contarPorArchivo(filasDe(NOMBRE_HOJA_DESCARGAS, ENCABEZADOS_DESCARGAS)),
    autorPorClave: autoresPorClave(),
    nombrePorEmail: nombresPorEmail()
  };
  guardarEnCacheGrande(cache, CLAVE_CACHE_ESTADISTICAS, JSON.stringify(estadisticas), CONFIG.CACHE_SEGUNDOS);
  return estadisticas;
}

/** Filas de datos (sin encabezado) de una hoja que se crea si no existe. */
function filasDe(nombre, encabezados) {
  return obtenerHoja(nombre, encabezados).getDataRange().getValues().slice(1);
}

function contarPorArchivo(filas) {
  var cuenta = {};
  filas.forEach(function (fila) {
    var clave = String(fila[2]);
    if (clave) cuenta[clave] = (cuenta[clave] || 0) + 1;
  });
  return cuenta;
}

function autoresPorClave() {
  var filas = SpreadsheetApp.openById(CONFIG.SHEET_ID).getSheets()[0].getDataRange().getValues().slice(1);
  var autores = {};
  filas.forEach(function (fila) {
    var id = String(fila[COLUMNA_REGISTRO_ID] || '');
    var email = String(fila[COLUMNA_REGISTRO_USUARIO] || '').trim().toLowerCase();
    if (id && email) autores[claveDeArchivo(id)] = email;
  });
  return autores;
}

function nombresPorEmail() {
  var nombres = {};
  obtenerHojaUsuarios().getDataRange().getValues().slice(1).forEach(function (fila) {
    nombres[String(fila[0]).trim().toLowerCase()] = String(fila[1] || '');
  });
  return nombres;
}

/** "Enzo Nahuel Rojo" → "Enzo R.": se reconoce al autor sin publicar su mail. */
function nombreCorto(nombre) {
  var partes = String(nombre || '').replace(/^'/, '').trim().split(/\s+/).filter(Boolean);
  if (!partes.length) return 'Colaborador';
  if (partes.length === 1) return partes[0];
  return partes[0] + ' ' + partes[partes.length - 1].charAt(0).toUpperCase() + '.';
}

/** Solo cuentan los archivos que siguen en Drive: lo borrado no suma puntos. */
function armarRanking(materias, estadisticas) {
  var porAutor = {};
  materias.forEach(function (materia) {
    materia.archivos.forEach(function (archivo) {
      var autor = estadisticas.autorPorClave[archivo.clave];
      if (!autor) return;
      var fila = porAutor[autor] || (porAutor[autor] = { archivos: 0, votos: 0 });
      fila.archivos += 1;
      fila.votos += estadisticas.votosPorClave[archivo.clave] || 0;
    });
  });
  return Object.keys(porAutor)
    .map(function (email) {
      var fila = porAutor[email];
      return {
        nombre: nombreCorto(estadisticas.nombrePorEmail[email]),
        archivos: fila.archivos,
        votos: fila.votos,
        puntos: fila.archivos * PUNTOS_POR_ARCHIVO + fila.votos * PUNTOS_POR_VOTO
      };
    })
    .sort(function (a, b) {
      return b.puntos - a.puntos || b.votos - a.votos || a.nombre.localeCompare(b.nombre, 'es');
    })
    .slice(0, TAMANO_RANKING);
}

function clavesVotadasPor(email) {
  return filasDe(NOMBRE_HOJA_VOTOS, ENCABEZADOS_VOTOS)
    .filter(function (fila) { return String(fila[1]).trim().toLowerCase() === email; })
    .map(function (fila) { return String(fila[2]); });
}

function clavesSubidasPor(email) {
  var autores = obtenerEstadisticas().autorPorClave;
  return Object.keys(autores).filter(function (clave) { return autores[clave] === email; });
}

function votar(usuario, clave, voto) {
  var archivo = buscarArchivoPorClave(clave);
  if (obtenerEstadisticas().autorPorClave[archivo.clave] === usuario.email) {
    fallar('No podés votar tu propio material.');
  }
  return conLock(function () {
    var hoja = obtenerHoja(NOMBRE_HOJA_VOTOS, ENCABEZADOS_VOTOS);
    var filas = hoja.getDataRange().getValues();
    var filaPropia = -1;
    var total = 0;
    for (var i = 1; i < filas.length; i++) {
      if (String(filas[i][2]) !== archivo.clave) continue;
      total++;
      if (String(filas[i][1]).trim().toLowerCase() === usuario.email) filaPropia = i + 1;
    }
    if (voto && filaPropia === -1) {
      hoja.appendRow([new Date(), textoSeguroParaPlanilla(usuario.email), archivo.clave]);
      total++;
    } else if (!voto && filaPropia !== -1) {
      hoja.deleteRow(filaPropia);
      total--;
    }
    CacheService.getScriptCache().remove(CLAVE_CACHE_ESTADISTICAS);
    return { ok: true, votado: voto, votos: total };
  });
}

/**
 * Una descarga por persona y archivo cada 6 horas (lo máximo que guarda la
 * caché): abrir el mismo PDF diez veces no debería inflar el contador.
 */
function registrarDescarga(usuario, clave) {
  var cache = CacheService.getScriptCache();
  var marca = 'descarga_' + hashHex(usuario.email + '|' + clave).slice(0, 32);
  if (cache.get(marca)) return;
  cache.put(marca, '1', 21600);
  obtenerHoja(NOMBRE_HOJA_DESCARGAS, ENCABEZADOS_DESCARGAS)
    .appendRow([new Date(), textoSeguroParaPlanilla(usuario.email), clave]);
}

// ──────────────────────────────── Listado ────────────────────────────────

function obtenerListado() {
  var cache = CacheService.getScriptCache();
  var enCache = leerDeCacheGrande(cache, CLAVE_CACHE_LISTADO);
  if (enCache) {
    return JSON.parse(enCache);
  }

  var materias = construirMaterias();
  guardarEnCacheGrande(cache, CLAVE_CACHE_LISTADO, JSON.stringify(materias), CONFIG.CACHE_SEGUNDOS);
  return materias;
}

/**
 * Lo que ve cualquiera: sin ID de Drive ni enlace, porque con cualquiera de
 * los dos se puede abrir el archivo sin iniciar sesión.
 */
function listadoPublico(materias, estadisticas) {
  return materias.map(function (materia) {
    return {
      nombre: materia.nombre,
      archivos: materia.archivos.map(function (archivo) {
        var autor = estadisticas.autorPorClave[archivo.clave];
        return {
          clave: archivo.clave,
          nombre: archivo.nombre,
          mimeType: archivo.mimeType,
          tamano: archivo.tamano,
          fecha: archivo.fecha,
          tipo: archivo.tipo,
          anio: archivo.anio,
          votos: estadisticas.votosPorClave[archivo.clave] || 0,
          descargas: estadisticas.descargasPorClave[archivo.clave] || 0,
          autor: autor ? nombreCorto(estadisticas.nombrePorEmail[autor]) : null
        };
      })
    };
  });
}

function buscarArchivoPorClave(clave) {
  return buscarArchivoYMateria(clave).archivo;
}

function buscarArchivoYMateria(clave) {
  if (typeof clave !== 'string' || clave === '') fallar('Solicitud inválida.');
  var materias = obtenerListado();
  for (var i = 0; i < materias.length; i++) {
    for (var j = 0; j < materias[i].archivos.length; j++) {
      if (materias[i].archivos[j].clave === clave) {
        return { archivo: materias[i].archivos[j], materia: materias[i].nombre };
      }
    }
  }
  fallar('Ese archivo ya no está disponible.');
}

function construirMaterias() {
  var materias = [];
  var carpetas = obtenerCarpetaRaiz().getFolders();
  while (carpetas.hasNext()) {
    var carpeta = carpetas.next();
    if (carpeta.isTrashed()) continue;
    materias.push({
      nombre: carpeta.getName(),
      archivos: listarArchivos(carpeta)
    });
  }
  materias.sort(function (a, b) {
    return a.nombre.localeCompare(b.nombre, 'es');
  });
  return materias;
}

function listarArchivos(carpeta) {
  var archivos = [];
  var iterador = carpeta.getFiles();
  while (iterador.hasNext()) {
    var archivo = iterador.next();
    if (archivo.isTrashed()) continue;
    archivos.push(describirArchivo(archivo));
  }
  archivos.sort(function (a, b) {
    return b.fecha < a.fecha ? -1 : b.fecha > a.fecha ? 1 : 0;
  });
  return archivos;
}

function describirArchivo(archivo) {
  var metadata = leerMetadata(archivo);
  return {
    id: archivo.getId(),
    clave: claveDeArchivo(archivo.getId()),
    nombre: archivo.getName(),
    url: archivo.getUrl(),
    mimeType: archivo.getMimeType(),
    tamano: archivo.getSize(),
    fecha: archivo.getDateCreated().toISOString(),
    tipo: metadata.tipo,
    anio: metadata.anio
  };
}

/**
 * Lee tipo y año desde la descripción (JSON). Los archivos cargados a mano en
 * Drive pueden no tenerla o tener texto libre, así que se toleran ambos casos.
 */
function leerMetadata(archivo) {
  var datos = {};
  try {
    datos = JSON.parse(archivo.getDescription() || '{}') || {};
  } catch (err) {
    datos = {};
  }
  return {
    tipo: TIPOS_VALIDOS.indexOf(datos.tipo) !== -1 ? datos.tipo : 'otro',
    anio: esAnioValido(datos.anio) ? datos.anio : null
  };
}

/**
 * El listado y las estadísticas superan los 100 KB que acepta cada valor de
 * CacheService cuando hay unos cientos de archivos; sin caché, cada visita
 * volvería a recorrer todo Drive. Por eso se guardan en partes, con un índice
 * en la clave principal.
 */
var CARACTERES_POR_PARTE = 30000; // En UTF-8 son hasta 90 KB: queda bajo el límite.

function guardarEnCacheGrande(cache, clave, valor, segundos) {
  try {
    // Cada escritura usa claves nuevas para que nunca se mezclen partes de dos versiones.
    var version = Utilities.getUuid().slice(0, 8);
    var cantidad = Math.max(1, Math.ceil(valor.length / CARACTERES_POR_PARTE));
    var partes = {};
    for (var i = 0; i < cantidad; i++) {
      partes[clave + '_' + version + '_' + i] =
        valor.slice(i * CARACTERES_POR_PARTE, (i + 1) * CARACTERES_POR_PARTE);
    }
    cache.putAll(partes, segundos);
    // El índice va al final: si algo falló antes, nadie llega a leer partes sueltas.
    cache.put(clave, JSON.stringify({ version: version, partes: cantidad }), segundos);
  } catch (err) {
    console.warn('No se pudo cachear "' + clave + '": ' + err);
  }
}

/** Devuelve el texto completo, o null si falta el índice o alguna parte (Google puede descartarlas). */
function leerDeCacheGrande(cache, clave) {
  var indice;
  try {
    indice = JSON.parse(cache.get(clave) || 'null');
  } catch (err) {
    return null;
  }
  if (!indice || !indice.version || !(indice.partes > 0)) return null;

  var claves = [];
  for (var i = 0; i < indice.partes; i++) claves.push(clave + '_' + indice.version + '_' + i);
  var partes = cache.getAll(claves);
  var texto = '';
  for (var j = 0; j < claves.length; j++) {
    if (typeof partes[claves[j]] !== 'string') return null;
    texto += partes[claves[j]];
  }
  return texto;
}

function guardarEnCache(cache, clave, valor, segundos) {
  // CacheService rechaza valores de más de 100 KB: en ese caso se sigue sin caché.
  try {
    cache.put(clave, valor, segundos);
  } catch (err) {
    console.warn('No se pudo cachear "' + clave + '": ' + err);
  }
}

/** Identificador público del archivo: no permite deducir el ID de Drive. */
function claveDeArchivo(id) {
  return hashHex(id).slice(0, 24);
}

function hashHex(texto) {
  var bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, texto, Utilities.Charset.UTF_8);
  return bytes.map(function (b) {
    return ('0' + (b & 0xff).toString(16)).slice(-2);
  }).join('');
}

// ──────────────────────────────── Subida ────────────────────────────────

function leerPedido(e) {
  if (!e || !e.postData || typeof e.postData.contents !== 'string') {
    fallar('Solicitud inválida.');
  }
  var pedido;
  try {
    pedido = JSON.parse(e.postData.contents);
  } catch (err) {
    fallar('Solicitud inválida.');
  }
  if (!pedido || typeof pedido !== 'object' || Array.isArray(pedido)) {
    fallar('Solicitud inválida.');
  }
  return pedido;
}

function procesarSubida(pedido, usuario) {
  validarTrampaAntiBots(pedido.website);
  var carpeta = buscarCarpetaDeMateria(pedido.materia);
  validarTipo(pedido.tipo);
  validarAnio(pedido.anio);
  var detalle = leerDetalleDeSubida(pedido);
  validarMimeType(pedido.mimeType);
  var bytes = decodificarArchivo(pedido.data);
  validarFirma(bytes, pedido.mimeType);

  var nombreFinal = armarNombreFinal(pedido.anio, pedido.tipo, detalle, pedido.mimeType);

  return conLock(function () {
    reservarCupoDeSubida(usuario);
    var archivo = crearArchivo(carpeta, bytes, pedido, detalle, nombreFinal);
    registrarEnPlanilla(pedido, archivo, bytes.length, usuario);
    CacheService.getScriptCache().removeAll([CLAVE_CACHE_LISTADO, CLAVE_CACHE_ESTADISTICAS]);
    return { id: archivo.getId(), nombre: archivo.getName(), url: archivo.getUrl() };
  });
}

/** Cuatrimestre (obligatorio), qué examen es (solo si es examen) y profesor (opcional). */
function leerDetalleDeSubida(pedido) {
  if (!NOMBRES_CUATRIMESTRE.hasOwnProperty(pedido.cuatrimestre)) {
    fallar('Elegí el cuatrimestre.');
  }
  var examen = null;
  if (pedido.tipo === 'examen') {
    if (typeof pedido.examen !== 'string' || !NOMBRES_EXAMEN.hasOwnProperty(pedido.examen)) {
      fallar('Elegí qué examen es: parcial, recuperatorio o final.');
    }
    examen = pedido.examen;
  }
  return {
    cuatrimestre: Number(pedido.cuatrimestre),
    examen: examen,
    profesor: limpiarTextoDeArchivo(pedido.profesor, MAX_LARGO_PROFESOR)
  };
}

// ───────────────────────────── Validaciones ─────────────────────────────

function validarTrampaAntiBots(website) {
  if (website !== undefined && website !== null && String(website) !== '') {
    fallar('Solicitud inválida.');
  }
}

function buscarCarpetaDeMateria(materia) {
  if (typeof materia !== 'string' || materia === '') {
    fallar('Elegí una materia.');
  }
  var candidatas = obtenerCarpetaRaiz().getFoldersByName(materia);
  while (candidatas.hasNext()) {
    var carpeta = candidatas.next();
    if (!carpeta.isTrashed() && carpeta.getName() === materia) {
      return carpeta;
    }
  }
  fallar('La materia elegida no existe.');
}

function validarTipo(tipo) {
  if (TIPOS_VALIDOS.indexOf(tipo) === -1) {
    fallar('El tipo de material no es válido.');
  }
}

function validarAnio(anio) {
  if (!esAnioValido(anio)) {
    fallar('El año tiene que estar entre ' + ANIO_MINIMO + ' y ' + anioActual() + '.');
  }
}

function esAnioValido(anio) {
  return typeof anio === 'number' &&
    Number.isInteger(anio) &&
    anio >= ANIO_MINIMO &&
    anio <= anioActual();
}

function anioActual() {
  return new Date().getFullYear();
}

function validarMimeType(mimeType) {
  if (!EXTENSIONES_POR_MIME.hasOwnProperty(mimeType)) {
    fallar('Solo se aceptan archivos PDF, JPG o PNG.');
  }
}

function decodificarArchivo(data) {
  if (typeof data !== 'string' || data === '') {
    fallar('El archivo está vacío.');
  }
  // Se descarta antes de decodificar para no gastar memoria en archivos enormes.
  var largoMaximoBase64 = Math.ceil(CONFIG.MAX_BYTES / 3) * 4;
  if (data.length > largoMaximoBase64 + 4) {
    fallar(mensajeArchivoGrande());
  }

  var bytes;
  try {
    bytes = Utilities.base64Decode(data);
  } catch (err) {
    fallar('No se pudo leer el archivo.');
  }
  if (!bytes || bytes.length === 0) {
    fallar('El archivo está vacío.');
  }
  if (bytes.length > CONFIG.MAX_BYTES) {
    fallar(mensajeArchivoGrande());
  }
  return bytes;
}

function mensajeArchivoGrande() {
  return 'El archivo supera los ' + Math.round(CONFIG.MAX_BYTES / (1024 * 1024)) + ' MB.';
}

function validarFirma(bytes, mimeType) {
  var firma = FIRMAS_POR_MIME[mimeType];
  if (bytes.length < firma.length) {
    fallar('El contenido del archivo no coincide con su tipo.');
  }
  for (var i = 0; i < firma.length; i++) {
    // Apps Script devuelve bytes con signo (-128..127).
    if ((bytes[i] & 0xff) !== firma[i]) {
      fallar('El contenido del archivo no coincide con su tipo.');
    }
  }
}

// ────────────────────────────── Guardado ──────────────────────────────

function conLock(funcion) {
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(20000);
  } catch (err) {
    fallar('Hay muchas subidas en este momento. Probá de nuevo en un rato.');
  }
  try {
    return funcion();
  } finally {
    lock.releaseLock();
  }
}

function reservarCupoDeSubida(usuario) {
  var cache = CacheService.getScriptCache();
  var hora = Utilities.formatDate(new Date(), 'GMT', 'yyyyMMddHH');
  var claveGeneral = 'subidas_' + hora;
  var claveUsuario = 'subidas_' + hora + '_' + hashHex(usuario.email).slice(0, 16);
  var general = parseInt(cache.get(claveGeneral) || '0', 10);
  var propias = parseInt(cache.get(claveUsuario) || '0', 10);
  if (propias >= CONFIG.MAX_SUBIDAS_POR_HORA_POR_USUARIO) {
    fallar('Llegaste al límite de ' + CONFIG.MAX_SUBIDAS_POR_HORA_POR_USUARIO +
      ' subidas por hora. Probá más tarde.');
  }
  if (general >= CONFIG.MAX_SUBIDAS_POR_HORA) {
    fallar('Se alcanzó el límite de subidas por hora. Probá más tarde.');
  }
  cache.put(claveGeneral, String(general + 1), 3600);
  cache.put(claveUsuario, String(propias + 1), 3600);
}

/**
 * "año - Tipo - cuatrimestre - examen - Prof. X.ext". El nombre original del
 * archivo no se usa: así todo queda ordenado y sin nombres como "IMG_1234".
 */
function armarNombreFinal(anio, tipo, detalle, mimeType) {
  var partes = [String(anio), capitalizar(tipo), NOMBRES_CUATRIMESTRE[detalle.cuatrimestre]];
  if (detalle.examen) partes.push(NOMBRES_EXAMEN[detalle.examen]);
  if (detalle.profesor) partes.push('Prof. ' + detalle.profesor);
  return partes.join(' - ') + '.' + EXTENSIONES_POR_MIME[mimeType];
}

/** Sin los caracteres que Drive o Windows no aceptan en un nombre de archivo. */
function limpiarTextoDeArchivo(texto, maximo) {
  return String(texto || '')
    .replace(/[\\\/:*?"<>|]/g, '')
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maximo)
    .trim();
}

function capitalizar(texto) {
  return texto.charAt(0).toUpperCase() + texto.slice(1);
}

function crearArchivo(carpeta, bytes, pedido, detalle, nombreFinal) {
  var blob = Utilities.newBlob(bytes, pedido.mimeType, nombreFinal);
  var archivo = carpeta.createFile(blob);
  archivo.setDescription(JSON.stringify({
    tipo: pedido.tipo,
    anio: pedido.anio,
    cuatrimestre: detalle.cuatrimestre,
    examen: detalle.examen,
    profesor: detalle.profesor || null
  }));
  archivo.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
  return archivo;
}

function registrarEnPlanilla(pedido, archivo, cantidadBytes, usuario) {
  var hoja = SpreadsheetApp.openById(CONFIG.SHEET_ID).getSheets()[0];
  hoja.appendRow([
    new Date(),
    textoSeguroParaPlanilla(pedido.materia),
    pedido.tipo,
    pedido.anio,
    textoSeguroParaPlanilla(archivo.getName()),
    archivo.getUrl(),
    archivo.getId(),
    cantidadBytes,
    textoSeguroParaPlanilla(usuario.email)
  ]);
}

/**
 * Un texto que empieza con = + - @ se interpretaría como fórmula en la Sheet;
 * el apóstrofo inicial obliga a guardarlo como texto plano.
 */
function textoSeguroParaPlanilla(texto) {
  var valor = String(texto);
  return /^[=+\-@]/.test(valor) ? "'" + valor : valor;
}

function obtenerCarpetaRaiz() {
  return DriveApp.getFolderById(CONFIG.ROOT_FOLDER_ID);
}

/**
 * Para ejecutar a mano desde el editor: hace que los cambios hechos
 * directamente en Drive (borrar, renombrar, agregar) se vean al instante.
 */
function limpiarCache() {
  CacheService.getScriptCache().removeAll([CLAVE_CACHE_LISTADO, CLAVE_CACHE_ESTADISTICAS]);
}

/*
 * ═══════════════════════════ CÓMO PUBLICARLO ═══════════════════════════
 *
 * Preparación (una sola vez)
 *  1. En Google Drive, creá la carpeta raíz y adentro una subcarpeta por
 *     materia. El nombre de cada subcarpeta es el que se ve en la web.
 *  2. Creá una Google Sheet de registro. En la fila 1 de la primera hoja:
 *     Fecha | Materia | Tipo | Año | Nombre | Enlace | ID | Bytes | Usuario
 *     La hoja "Usuarios" se crea sola la primera vez que alguien inicia sesión.
 *  3. Creá el ID de cliente de OAuth en Google Cloud (tipo "Aplicación web",
 *     origen autorizado: la URL de la web) y pegalo en CONFIG.GOOGLE_CLIENT_ID.
 *     Tiene que ser el mismo que usa la web.
 *
 * Subidas
 *  - De a un archivo. El nombre lo arma el script con los datos elegidos:
 *    "año - Tipo - cuatrimestre - examen (si es examen) - Prof. X (opcional)".
 *    El nombre original del archivo no se usa.
 *
 * Pedidos y panel de admin (hoja "Solicitudes", se crea sola)
 *  - El lector puede pedir ser colaborador y el colaborador, ser admin. Se
 *    agrega una fila "pendiente" y les llega un mail a todos los admins.
 *  - Los admins aprueban o rechazan desde <web>/admin/, donde también pueden
 *    cambiarle el rol a cualquiera (menos a sí mismos). A quien pidió le llega
 *    un mail con el resultado.
 *  - Sigue funcionando a mano: cambiar el Rol en "Usuarios" o poner
 *    "rechazada" en la columna Estado de "Solicitudes".
 *  - El panel muestra el espacio usado y los archivos más pesados. Los admins
 *    pueden eliminar archivos: van a la papelera de Drive (se recuperan desde
 *    ahí durante 30 días) y queda constancia en la hoja "Eliminados".
 *  - También pueden cambiarles el nombre (la extensión no se toca); queda
 *    constancia en la hoja "Renombrados".
 *
 * Votos y descargas (hojas "Votos" y "Descargas", se crean solas)
 *  - Un voto "Me sirvió" por persona y archivo; no se vota lo propio.
 *  - Una descarga cuenta una vez por persona y archivo cada 6 horas.
 *  - Ranking: 3 puntos por archivo subido que sigue en Drive y 1 por cada
 *    voto recibido. Se muestra el nombre abreviado, nunca el mail.
 *
 * Roles (columna "Rol" de la hoja "Usuarios")
 *  - lector:      ve el listado y descarga. Es el rol de todo el que entra.
 *  - colaborador: además puede subir. Lo pone un admin a mano.
 *  - admin:       igual que colaborador; es quien aprueba a los demás.
 *  - bloqueado:   no puede descargar ni subir.
 *
 * Cada vez que cambies el código
 *  - Guardá y andá a Implementar → Gestionar implementaciones → lápiz →
 *    Versión: "Nueva versión" → Implementar. Así la URL /exec no cambia.
 *  - Si el código usa un permiso nuevo de Google, ejecutá una vez cualquier
 *    función (por ejemplo limpiarCache) para aceptarlo.
 *
 * Notas
 *  - Los cambios hechos a mano en Drive tardan hasta 5 minutos en verse;
 *    ejecutá limpiarCache para verlos al instante.
 *  - Los errores internos se ven en script.google.com → Ejecuciones.
 */
