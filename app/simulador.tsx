/**
 * Pantalla: Simulador de crédito FOVISSSTE (Mi FOVISSSTE, antes Tradicional)
 * Ruta: /simulador            → desde el inicio (al final se liga a un prospecto o se crea uno)
 *       /simulador?contactoId → desde un prospecto (se guarda ligado a él)
 *
 * Igual que la SOFOM: sueldo base = 5 seguros ISSSTE del talón ÷ 0.10625 (se suman las
 * plazas activas); descuento 30 % en cada plaza y el neto debe alcanzar (liquidez).
 *
 * Funciona sin internet y con 2G/3G: el cálculo se hace en el teléfono con los
 * parámetros del panel guardados la última vez que hubo señal. Leer el talón con foto
 * o PDF sí necesita internet; sin señal se avisa y se capturan los importes a mano.
 * Guardar sin señal queda en cola y se sube solo al volver la señal.
 */
import type DocScannerT from 'react-native-document-scanner-plugin';
import type RNImageToPdfT from 'react-native-image-to-pdf';
import { Ionicons } from '@expo/vector-icons';
import * as DocumentPicker from 'expo-document-picker';
import * as ImagePicker from 'expo-image-picker';
import { router, useLocalSearchParams } from 'expo-router';
import React, { useEffect, useState } from 'react';
import {
  ActivityIndicator, Alert, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, Text,
  TextInput, TouchableOpacity, View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { getContactos, getParametrosSimulador, guardarSimulacion, leerTalon } from '../src/services/api';
import { useSyncContext } from '../src/contexts/SyncContext';
import { getCacheContactos } from '../src/services/offline';
import { comprimirFoto } from '../src/utils/comprimirFoto';
import {
  calcularLocal, guardarParametros, leerParametros, PARAMETROS_POR_DEFECTO, type ParametrosFovissste,
} from '../src/utils/simuladorFovissste';
import { Colors, Radius, Spacing, Typography } from '../src/theme';
import type { Contacto, EntradaSimulador, ResultadoSimulador, SegurosPlaza, TalonLeido } from '../src/types';

let DocumentScanner: typeof DocScannerT | null = null;
let RNImageToPdf: typeof RNImageToPdfT | null = null;
try {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  DocumentScanner = (require('react-native-document-scanner-plugin') as { default: typeof DocScannerT }).default;
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  RNImageToPdf = (require('react-native-image-to-pdf') as { default: typeof RNImageToPdfT }).default;
} catch { /* sin módulos nativos (Expo Go): se usa la cámara simple */ }

type ClaveSeguro = Exclude<keyof SegurosPlaza, 'neto'>;

/** Concepto → etiqueta y clave en el talón ISSSTE. */
const SEGUROS: { clave: ClaveSeguro; label: string; codigo: string }[] = [
  { clave: 'retiro',            label: 'Seguro de retiro',                codigo: '204A' },
  { clave: 'salud_activo',      label: 'Salud trabajadores en activo',    codigo: '202A' },
  { clave: 'salud_pensionados', label: 'Salud trabajadores pensionados',  codigo: '202B' },
  { clave: 'invalidez',         label: 'Invalidez y vida',                codigo: '204B' },
  { clave: 'servicios',         label: 'Servicios sociales y culturales', codigo: '204C' },
];
const FACTOR = 0.10625;
const TIEMPO_MAXIMO_TALON = 90_000; // con 2G una foto puede tardar; después se ofrece capturar a mano

type PlazaTexto = Record<ClaveSeguro | 'neto', string>;
const plazaVacia = (): PlazaTexto => ({ retiro: '', salud_activo: '', salud_pensionados: '', invalidez: '', servicios: '', neto: '' });
const num = (s: string): number | null => {
  const n = parseFloat(s.replace(/[$,\s]/g, ''));
  return Number.isFinite(n) ? n : null;
};
const pesos = (n: number) => `$${n.toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const basePlaza = (p: PlazaTexto) => SEGUROS.reduce((s, c) => s + (num(p[c.clave]) ?? 0), 0) / FACTOR;
const esErrorDeRed = (e: unknown) => /network|failed to fetch|timeout|abort|internet/i.test(e instanceof Error ? e.message : String(e));

export default function SimuladorScreen() {
  const insets = useSafeAreaInsets();
  const { online, encolar } = useSyncContext();
  const { contactoId, contactoNombre } = useLocalSearchParams<{ contactoId?: string; contactoNombre?: string }>();
  const idProspecto = contactoId ? Number(contactoId) : undefined;

  const [params, setParams]       = useState<ParametrosFovissste>(PARAMETROS_POR_DEFECTO);
  const [modalidad, setModalidad] = useState<'activo' | 'pensionado'>('activo');
  const [esquema, setEsquema]     = useState<'uma' | 'pesos'>('uma');
  const [programa, setPrograma]   = useState<string>('general');
  const [plazas, setPlazas]       = useState<PlazaTexto[]>([plazaVacia()]);
  const [sinTalon, setSinTalon]   = useState(false);
  const [sueldoMensual, setSueldoMensual] = useState('');
  const [pension, setPension]     = useState('');
  const [subcuenta, setSubcuenta] = useState('');
  const [tasa, setTasa]           = useState(String(PARAMETROS_POR_DEFECTO.tasas.uma.default));
  const [plazo, setPlazo]         = useState(String(PARAMETROS_POR_DEFECTO.plazo_maximo));
  const [edad, setEdad]           = useState('');
  const [conyugal, setConyugal]   = useState(false);
  const [infCredito, setInfCredito]     = useState('');
  const [infSubcuenta, setInfSubcuenta] = useState('');

  const [leyendo, setLeyendo]     = useState<number | null>(null);   // plaza que se está leyendo
  const [resultado, setResultado] = useState<ResultadoSimulador | null>(null);
  const [guardando, setGuardando] = useState(false);
  const [buscador, setBuscador]   = useState(false);
  const [verAyuda, setVerAyuda]   = useState(!contactoId);

  // Parámetros: primero la copia del teléfono (sirve sin señal); con señal se actualizan.
  // Tasa y plazo sugeridos se ponen UNA vez: si la señal parpadea no se borra lo capturado.
  const inicializado = React.useRef(false);
  useEffect(() => {
    let vivo = true;
    leerParametros().then(p => {
      if (!vivo) return;
      setParams(p);
      if (!inicializado.current) {
        inicializado.current = true;
        setTasa(String(p.tasas.uma.default));
        setPlazo(String(p.plazo_maximo));
      }
    });
    if (online) {
      getParametrosSimulador()
        .then(p => {
          const nuevos = { ...PARAMETROS_POR_DEFECTO, ...p } as ParametrosFovissste;
          guardarParametros(nuevos);
          if (vivo) setParams(nuevos);
        })
        .catch(() => { /* sin señal o 2G lento: se queda la copia */ });
    }
    return () => { vivo = false; };
  }, [online]);

  const limpiar = () => setResultado(null);

  /** Tasa sugerida según esquema y programa (los programas aplican al crédito en UMA). */
  const rangoTasa = (e: 'uma' | 'pesos', prog: string) =>
    (e === 'uma' ? params.programas[prog]?.tasa : null) ?? params.tasas[e];

  const cambiarEsquema = (e: 'uma' | 'pesos') => {
    setEsquema(e);
    setTasa(String(rangoTasa(e, programa).default));
    limpiar();
  };
  const cambiarPrograma = (prog: string) => {
    setPrograma(prog);
    setTasa(String(rangoTasa(esquema, prog).default));
    limpiar();
  };
  const cambiarModalidad = (m: 'activo' | 'pensionado') => {
    setModalidad(m);
    setPlazo(String(m === 'pensionado' ? params.plazo_pensionados : params.plazo_maximo));
    limpiar();
  };

  // ── Talón: cámara, archivo o captura ────────────────────────────────────────
  const aplicarTalon = (plaza: number, t: TalonLeido) => {
    setPlazas(prev => prev.map((p, i) => {
      if (i !== plaza) return p;
      const nuevo = plazaVacia();
      SEGUROS.forEach(c => { nuevo[c.clave] = t.seguros[c.clave] != null ? String(t.seguros[c.clave]) : ''; });
      nuevo.neto = t.neto != null ? String(t.neto) : '';
      return nuevo;
    }));
    limpiar();
    const varios = (t.talones_en_archivo ?? 1) > 1
      ? ` Se usó el último talón${t.quincena ? ` (quincena ${t.quincena})` : ''} de ${t.talones_en_archivo} que venían en el archivo.` : '';
    if (!t.completo) Alert.alert('Revisa los importes', `No se leyeron los 5 seguros. Completa a mano los que falten.${varios}`);
    else if (t.revisar) Alert.alert('Revisa los importes', `Los seguros leídos no cuadran entre sí. Compáralos con el talón.${varios}`);
    else if (varios) Alert.alert('Talón leído', varios.trim());
  };

  const avisoSinSenal = () => Alert.alert(
    'Sin internet',
    'Leer el talón con foto o PDF necesita internet. Captura a mano los importes de los 5 seguros del ISSSTE y el neto; el cálculo funciona sin señal.',
  );

  const enviarTalon = async (plaza: number, uri: string, mime: string, nombre: string) => {
    if (!online) return avisoSinSenal();
    setLeyendo(plaza);
    try {
      const lectura = leerTalon(uri, mime, nombre);
      const limite = new Promise<never>((_, rej) => setTimeout(() => rej(new Error('timeout')), TIEMPO_MAXIMO_TALON));
      const lista = await Promise.race([lectura, limite]);
      aplicarTalon(plaza, lista[0]);
    } catch (e) {
      if (esErrorDeRed(e)) {
        Alert.alert('La señal está muy lenta', 'No se pudo leer el talón. Captura a mano los importes de los 5 seguros del ISSSTE y el neto, o inténtalo con mejor señal.');
      } else {
        Alert.alert('No se pudo leer el talón', e instanceof Error ? e.message : 'Captura los importes a mano.');
      }
    } finally {
      setLeyendo(null);
    }
  };

  const escanearTalon = async (plaza: number) => {
    if (!online) return avisoSinSenal();
    try {
      if (DocumentScanner && RNImageToPdf) {
        // Calidad media: el talón se lee igual y la foto pesa menos (señal 2G/3G)
        const { scannedImages } = await DocumentScanner.scanDocument({ croppedImageQuality: 60, maxNumDocuments: 4 });
        if (!scannedImages?.length) return;
        const { filePath } = await RNImageToPdf.createPDFbyImages({
          imagePaths: scannedImages.map(u => u.replace(/^file:\/\//, '')),
          name: `talon_${Date.now()}`,
        });
        await enviarTalon(plaza, filePath.startsWith('file://') ? filePath : `file://${filePath}`, 'application/pdf', 'talon.pdf');
        return;
      }
      const permiso = await ImagePicker.requestCameraPermissionsAsync();
      if (permiso.status !== 'granted') {
        Alert.alert('Permiso requerido', 'Activa el acceso a la cámara en Configuración.');
        return;
      }
      const r = await ImagePicker.launchCameraAsync({ mediaTypes: ['images'], quality: 0.8 });
      if (r.canceled || !r.assets[0]) return;
      const foto = await comprimirFoto(r.assets[0].uri, 'talon');
      await enviarTalon(plaza, foto.uri, foto.type, foto.name);
    } catch (e) {
      Alert.alert('Error al escanear', e instanceof Error ? e.message : '');
    }
  };

  const subirTalon = async (plaza: number) => {
    if (!online) return avisoSinSenal();
    const r = await DocumentPicker.getDocumentAsync({ type: ['application/pdf', 'image/*'], copyToCacheDirectory: true });
    if (r.canceled || !r.assets?.[0]) return;
    const a = r.assets[0];
    const mime = a.mimeType ?? 'application/pdf';
    if (mime.startsWith('image/')) {
      const foto = await comprimirFoto(a.uri, 'talon');
      return enviarTalon(plaza, foto.uri, foto.type, foto.name);
    }
    await enviarTalon(plaza, a.uri, mime, a.name ?? 'talon.pdf');
  };

  const setCampo = (plaza: number, clave: ClaveSeguro | 'neto', valor: string) => {
    setPlazas(prev => prev.map((p, i) => (i === plaza ? { ...p, [clave]: valor } : p)));
    limpiar();
  };

  // ── Calcular (en el teléfono, sin esperar a la red) ─────────────────────────
  const entrada = (): EntradaSimulador => ({
    modalidad,
    esquema,
    ...(esquema === 'uma' && programa !== 'general' ? { programa } : {}),
    ...(modalidad === 'pensionado'
      ? { pension_mensual: num(pension) }
      : sinTalon
        ? { sueldo_base_mensual: num(sueldoMensual) }
        : {
            plazas: plazas.map(p => {
              const s = {} as SegurosPlaza;
              SEGUROS.forEach(c => { s[c.clave] = num(p[c.clave]); });
              s.neto = num(p.neto);
              return s;
            }),
          }),
    subcuenta: num(subcuenta),
    tasa:      num(tasa),
    plazo:     num(plazo),
    edad:      num(edad),
    ...(modalidad === 'activo' && conyugal
      ? { conyuge_infonavit_credito: num(infCredito), conyuge_infonavit_subcuenta: num(infSubcuenta) }
      : {}),
  });

  const faltaDato = (): string | null => {
    const t = num(tasa);
    if (t == null || t < 0 || t > 30) return 'Escribe una tasa anual entre 0 y 30 %.';
    const e = num(edad);
    if (edad.trim() !== '' && (e == null || e < 18 || e > 90)) return 'La edad debe ser de 18 a 90 años (o déjala vacía).';
    if (plazo.trim() !== '' && ((num(plazo) ?? 0) < 1)) return 'El plazo debe ser de al menos 1 año.';
    if (modalidad === 'activo' && conyugal && !((num(infCredito) ?? 0) > 0)) return 'Escribe el monto de crédito INFONAVIT del cónyuge (de su precalificación) o quita la opción conyugal.';
    if (modalidad === 'pensionado') return (num(pension) ?? 0) > 0 ? null : 'Escribe el monto de la pensión mensual.';
    if (sinTalon) return (num(sueldoMensual) ?? 0) > 0 ? null : 'Escribe el sueldo base mensual.';
    return plazas.some(p => basePlaza(p) > 0) ? null : 'Lee el talón o captura los importes de los seguros del ISSSTE.';
  };

  const calcular = () => {
    const falta = faltaDato();
    if (falta) {
      Alert.alert('Faltan datos', falta);
      return;
    }
    setResultado(calcularLocal(entrada(), params));
  };

  // ── Guardar / ligar (sin señal queda en cola) ───────────────────────────────
  const guardarEn = async (id: number, nombre?: string) => {
    setGuardando(true);
    try {
      if (!online) {
        await encolar('crear_simulacion', { ...entrada(), contacto_id: id } as unknown as Record<string, unknown>);
        setBuscador(false);
        Alert.alert('Guardada sin internet', 'La simulación se subirá al prospecto en cuanto haya señal.', [{ text: 'OK', onPress: () => router.back() }]);
        return;
      }
      await guardarSimulacion(entrada(), id);
      setBuscador(false);
      Alert.alert('Simulación guardada', nombre ? `Quedó en el prospecto ${nombre}.` : 'Quedó en el prospecto.', [
        { text: 'Ver prospecto', onPress: () => router.replace(`/prospectos/${id}`) },
        { text: 'OK', style: 'cancel', onPress: () => router.back() },
      ]);
    } catch (e) {
      if (esErrorDeRed(e)) {
        await encolar('crear_simulacion', { ...entrada(), contacto_id: id } as unknown as Record<string, unknown>);
        setBuscador(false);
        Alert.alert('Guardada sin internet', 'La señal falló; la simulación se subirá en cuanto haya señal.', [{ text: 'OK', onPress: () => router.back() }]);
      } else {
        Alert.alert('No se pudo guardar', e instanceof Error ? e.message : '');
      }
    } finally {
      setGuardando(false);
    }
  };

  /**
   * Prospecto creado sin señal que aún no se sube: la simulación se encola apuntando a su
   * id local; al volver la señal se sube primero el prospecto y el servidor la liga sola.
   */
  const guardarEnPendiente = async (c: Contacto) => {
    setGuardando(true);
    try {
      await encolar('crear_simulacion', { ...entrada(), contacto_local: c._local_id } as unknown as Record<string, unknown>);
      setBuscador(false);
      Alert.alert('Guardada sin internet', `La simulación se subirá al prospecto ${c.nombre} en cuanto haya señal (primero se sube el prospecto).`, [{ text: 'OK', onPress: () => router.back() }]);
    } finally {
      setGuardando(false);
    }
  };

  /** El prospecto nuevo se guarda junto con la simulación (también sin señal). */
  const crearProspecto = () => {
    router.push({ pathname: '/prospectos/nuevo', params: { simulacion: JSON.stringify(entrada()) } });
  };

  // ── Render ──────────────────────────────────────────────────────────────────
  const rango = rangoTasa(esquema, programa);

  return (
    <KeyboardAvoidingView style={s.screen} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <View style={[s.topBar, { paddingTop: insets.top + 8 }]}>
        <TouchableOpacity onPress={() => router.back()} style={s.backBtn} accessibilityLabel="Regresar">
          <Ionicons name="arrow-back" size={22} color={Colors.dark[700]} />
        </TouchableOpacity>
        <Text style={s.topTitle}>Simulador FOVISSSTE</Text>
        <View style={{ width: 40 }} />
      </View>

      <ScrollView contentContainerStyle={[s.body, { paddingBottom: insets.bottom + 40 }]} keyboardShouldPersistTaps="handled">
        {!online && (
          <View style={s.sinSenal}>
            <Ionicons name="cloud-offline" size={18} color={Colors.gold[700]} />
            <Text style={s.sinSenalText}>Sin internet: captura a mano los importes del talón. El cálculo funciona igual y lo que guardes se sube cuando haya señal.</Text>
          </View>
        )}

        {contactoNombre ? (
          <View style={s.chipProspecto}>
            <Ionicons name="person" size={16} color={Colors.gold[700]} />
            <Text style={s.chipProspectoText}>Para {contactoNombre}</Text>
          </View>
        ) : null}

        <TouchableOpacity style={s.ayudaCab} onPress={() => setVerAyuda(v => !v)} accessibilityRole="button">
          <Ionicons name="help-circle" size={20} color={Colors.gold[700]} />
          <Text style={s.ayudaCabText}>¿Cómo se usa?</Text>
          <Ionicons name={verAyuda ? 'chevron-up' : 'chevron-down'} size={18} color={Colors.gold[700]} />
        </TouchableOpacity>
        {verAyuda && (
          <View style={s.ayudaCaja}>
            {[
              'Elige si es trabajador activo o pensionado.',
              'Toca «Tomar foto» o «Subir PDF o foto» con el último talón de pago. Se llenan solos los 5 seguros del ISSSTE y el neto. Sin internet, escríbelos: 204A, 202A, 202B, 204B y 204C (en descuentos) y el importe neto.',
              'Si tiene más de una plaza activa, toca «Agregar otra plaza» y haz lo mismo con el talón de cada una.',
              'Revisa programa, tasa y plazo (vienen sugeridos) y, si lo sabes, el saldo de la subcuenta de vivienda (estado de cuenta AFORE o PENSIONISSSTE).',
              'Toca «Calcular» y guarda el resultado en el prospecto.',
            ].map((t, i) => (
              <View key={i} style={s.ayudaPaso}>
                <Text style={s.ayudaNum}>{i + 1}</Text>
                <Text style={s.ayudaText}>{t}</Text>
              </View>
            ))}
            <Text style={s.ayudaNota}>Sueldo base, descuento ({params.descuento_nomina} %) y liquidez se calculan igual que la SOFOM. El monto es un estimado: el oficial lo da FOVISSSTE al inscribir al trabajador.</Text>
            <TouchableOpacity onPress={() => router.push('/ayuda')}>
              <Text style={s.linkText}>Ver la guía completa</Text>
            </TouchableOpacity>
          </View>
        )}

        <Segmento opciones={[['activo', 'Trabajador activo'], ['pensionado', 'Pensionado']]} valor={modalidad} onChange={v => cambiarModalidad(v as 'activo' | 'pensionado')} />

        {modalidad === 'activo' ? (
          <>
            <Text style={s.seccion}>Sueldo base (del último talón de pago)</Text>
            {sinTalon ? (
              <Campo label="Sueldo base mensual de cotización" valor={sueldoMensual} onChange={v => { setSueldoMensual(v); limpiar(); }} prefijo="$" />
            ) : (
              plazas.map((p, i) => (
                <View key={i} style={s.card}>
                  <View style={s.cardCab}>
                    <Text style={s.cardTitulo}>{plazas.length > 1 ? `Plaza ${i + 1}` : 'Talón'}</Text>
                    {plazas.length > 1 && (
                      <TouchableOpacity onPress={() => { setPlazas(prev => prev.filter((_, j) => j !== i)); limpiar(); }} accessibilityLabel={`Quitar plaza ${i + 1}`}>
                        <Ionicons name="trash-outline" size={20} color={Colors.dark[500]} />
                      </TouchableOpacity>
                    )}
                  </View>
                  <View style={s.filaBotones}>
                    <TouchableOpacity style={[s.btnTalon, !online && s.btnApagado]} onPress={() => escanearTalon(i)} disabled={leyendo !== null}>
                      <Ionicons name="camera" size={20} color={Colors.dark[900]} />
                      <Text style={s.btnTalonText}>Tomar foto</Text>
                    </TouchableOpacity>
                    <TouchableOpacity style={[s.btnTalon, !online && s.btnApagado]} onPress={() => subirTalon(i)} disabled={leyendo !== null}>
                      <Ionicons name="document-attach" size={20} color={Colors.dark[900]} />
                      <Text style={s.btnTalonText}>Subir PDF o foto</Text>
                    </TouchableOpacity>
                  </View>
                  {leyendo === i && <View style={s.leyendo}><ActivityIndicator color={Colors.gold[400]} /><Text style={s.leyendoText}>Leyendo el talón… con señal lenta puede tardar.</Text></View>}
                  <Text style={s.ayuda}>{online ? 'O escribe' : 'Escribe'} los importes de la quincena (sección de descuentos del ISSSTE):</Text>
                  {SEGUROS.map(c => (
                    <Campo key={c.clave} label={`${c.codigo} · ${c.label}`} valor={p[c.clave]} onChange={v => setCampo(i, c.clave, v)} prefijo="$" compacto />
                  ))}
                  <Campo label="Importe neto de la quincena (para revisar liquidez)" valor={p.neto} onChange={v => setCampo(i, 'neto', v)} prefijo="$" compacto />
                  <Text style={s.baseCalculada}>Sueldo base quincenal: <Text style={s.baseValor}>{pesos(basePlaza(p))}</Text></Text>
                </View>
              ))
            )}
            {!sinTalon && plazas.length < 10 && (
              <TouchableOpacity style={s.linkBtn} onPress={() => { setPlazas(prev => [...prev, plazaVacia()]); limpiar(); }}>
                <Ionicons name="add-circle-outline" size={18} color={Colors.gold[700]} />
                <Text style={s.linkText}>Agregar otra plaza</Text>
              </TouchableOpacity>
            )}
            <TouchableOpacity style={s.linkBtn} onPress={() => { setSinTalon(v => !v); limpiar(); }}>
              <Ionicons name="swap-horizontal" size={18} color={Colors.gold[700]} />
              <Text style={s.linkText}>{sinTalon ? 'Usar los seguros del talón (exacto)' : 'No tengo el talón: escribir el sueldo base'}</Text>
            </TouchableOpacity>
          </>
        ) : (
          <>
            <Text style={s.seccion}>Pensión</Text>
            <Campo label="Pensión mensual" valor={pension} onChange={v => { setPension(v); limpiar(); }} prefijo="$" />
          </>
        )}

        <Text style={s.seccion}>Crédito</Text>
        <Segmento opciones={[['uma', 'En UMA'], ['pesos', 'En pesos']]} valor={esquema} onChange={v => cambiarEsquema(v as 'uma' | 'pesos')} />
        {esquema === 'uma' && (
          <View style={{ marginTop: Spacing.sm }}>
            <Text style={s.label}>Programa</Text>
            <Segmento
              opciones={Object.entries(params.programas).map(([k, v]) => [k, v.label] as [string, string])}
              valor={programa}
              onChange={cambiarPrograma}
            />
          </View>
        )}
        <View style={s.fila2}>
          <View style={{ flex: 1 }}>
            <Campo label={`Tasa anual % (${rango.min}–${rango.max})`} valor={tasa} onChange={v => { setTasa(v); limpiar(); }} />
          </View>
          <View style={{ flex: 1 }}>
            <Campo label={`Plazo (años, máx. ${modalidad === 'pensionado' ? params.plazo_pensionados : params.plazo_maximo})`} valor={plazo} onChange={v => { setPlazo(v); limpiar(); }} />
          </View>
        </View>
        <Campo label="Saldo de la subcuenta de vivienda (opcional)" valor={subcuenta} onChange={v => { setSubcuenta(v); limpiar(); }} prefijo="$" />
        {modalidad === 'activo' && (
          <>
            <TouchableOpacity style={s.linkBtn} onPress={() => { setConyugal(v => !v); limpiar(); }} accessibilityRole="checkbox" accessibilityState={{ checked: conyugal }}>
              <Ionicons name={conyugal ? 'checkbox' : 'square-outline'} size={20} color={Colors.gold[700]} />
              <Text style={s.linkText}>Crédito conyugal: el cónyuge cotiza en INFONAVIT</Text>
            </TouchableOpacity>
            {conyugal && (
              <View style={s.card}>
                <Text style={s.ayuda}>FOVISSSTE presta el 100 %. Del crédito INFONAVIT del cónyuge se toma el {params.infonavit_escrituras ?? 5} % para escrituras. El monto sale de su precalificación en Mi Cuenta Infonavit.</Text>
                <Campo label="Crédito INFONAVIT del cónyuge (precalificación)" valor={infCredito} onChange={v => { setInfCredito(v); limpiar(); }} prefijo="$" />
                <Campo label="Subcuenta INFONAVIT del cónyuge (opcional)" valor={infSubcuenta} onChange={v => { setInfSubcuenta(v); limpiar(); }} prefijo="$" />
              </View>
            )}
          </>
        )}
        <Campo label="Edad (opcional)" valor={edad} onChange={v => { setEdad(v); limpiar(); }} />

        <TouchableOpacity style={s.btnOro} onPress={calcular} disabled={leyendo !== null}>
          <Ionicons name="calculator" size={22} color={Colors.dark[900]} />
          <Text style={s.btnOroText}>Calcular</Text>
        </TouchableOpacity>

        {resultado && (
          <View style={s.resultado}>
            <Text style={s.resEtiqueta}>Monto estimado del crédito</Text>
            <Text style={s.resMonto}>{pesos(resultado.monto_credito)}</Text>
            {resultado.conyugal ? (
              <>
                <Text style={s.resSub}>FOVISSSTE (titular) · + INFONAVIT del cónyuge {pesos(resultado.conyugal.infonavit_neto)} (ya sin el {resultado.conyugal.porcentaje_escrituras} % de escrituras) = {pesos(resultado.conyugal.total_creditos)}</Text>
                <Text style={s.resSub}>Con las subcuentas: vivienda de hasta {pesos(resultado.valor_vivienda)}</Text>
              </>
            ) : resultado.subcuenta > 0 && (
              <Text style={s.resSub}>+ subcuenta {pesos(resultado.subcuenta)} = vivienda de hasta {pesos(resultado.valor_vivienda)}</Text>
            )}
            {resultado.liquidez && (
              <View style={[s.liquidez, resultado.liquidez.alcanza ? s.liquidezOk : s.liquidezMal]}>
                <Ionicons name={resultado.liquidez.alcanza ? 'checkmark-circle' : 'close-circle'} size={18} color={resultado.liquidez.alcanza ? Colors.success : "#b91c1c"} />
                <Text style={s.liquidezText}>
                  {resultado.liquidez.alcanza
                    ? `Tiene liquidez: le quedan ${pesos(resultado.liquidez.le_queda)} por quincena después del descuento.`
                    : 'No tiene liquidez para el descuento. Revisa sus préstamos o descuentos vigentes.'}
                </Text>
              </View>
            )}
            <Fila label={modalidad === 'pensionado' ? 'Pensión mensual' : 'Sueldo base mensual'} valor={pesos(resultado.sueldo_base_mensual)} />
            <Fila label={`Descuento (${resultado.porcentaje_pago} %)`} valor={`${pesos(resultado.pago_maximo_quincenal)} por quincena`} />
            {modalidad === 'activo' && resultado.aportacion_dependencia_mensual != null && (
              <Fila label={`Aporta la dependencia (${params.aportacion} %)`} valor={`${pesos(resultado.aportacion_dependencia_mensual)} / mes`} />
            )}
            <Fila label="Tasa y plazo" valor={`${resultado.tasa_anual} % · ${resultado.plazo_anios} años`} />
            <Fila label="Tope del crédito" valor={pesos(resultado.tope)} />
            {resultado.avisos.map((a, i) => (
              <View key={i} style={s.aviso}><Ionicons name="alert-circle" size={16} color={Colors.gold[700]} /><Text style={s.avisoText}>{a}</Text></View>
            ))}
            {resultado.notas.map((n, i) => <Text key={i} style={s.nota}>• {n}</Text>)}

            {idProspecto ? (
              <TouchableOpacity style={s.btnOro} onPress={() => guardarEn(idProspecto, contactoNombre)} disabled={guardando}>
                <Ionicons name="save" size={20} color={Colors.dark[900]} />
                <Text style={s.btnOroText}>Guardar en el prospecto</Text>
              </TouchableOpacity>
            ) : (
              <>
                <TouchableOpacity style={s.btnOro} onPress={() => setBuscador(true)} disabled={guardando}>
                  <Ionicons name="link" size={20} color={Colors.dark[900]} />
                  <Text style={s.btnOroText}>Guardar en un prospecto</Text>
                </TouchableOpacity>
                <TouchableOpacity style={s.btnClaro} onPress={crearProspecto} disabled={guardando}>
                  <Ionicons name="person-add" size={18} color={Colors.dark[700]} />
                  <Text style={s.btnClaroText}>Crear prospecto nuevo con esta simulación</Text>
                </TouchableOpacity>
              </>
            )}
          </View>
        )}
      </ScrollView>

      <BuscadorProspecto
        visible={buscador}
        online={online}
        onClose={() => setBuscador(false)}
        onElegir={c => (c.id > 0 ? guardarEn(c.id, c.nombre) : guardarEnPendiente(c))}
      />
    </KeyboardAvoidingView>
  );
}

function BuscadorProspecto({ visible, online, onClose, onElegir }: { visible: boolean; online: boolean; onClose: () => void; onElegir: (c: Contacto) => void }) {
  const insets = useSafeAreaInsets();
  const [q, setQ] = useState('');
  const [lista, setLista] = useState<Contacto[]>([]);
  const [cargando, setCargando] = useState(false);

  useEffect(() => {
    if (!visible) return;
    const t = setTimeout(async () => {
      setCargando(true);
      try {
        if (online) {
          setLista((await getContactos({ q: q.trim() || undefined })).data);
        } else {
          // Sin señal: prospectos guardados en el teléfono, incluidos los creados sin señal que aún no se suben
          const texto = q.trim().toLowerCase();
          setLista((await getCacheContactos())
            .filter(c => (c.id > 0 || !!c._local_id) && (!texto || c.nombre.toLowerCase().includes(texto) || (c.telefono ?? '').includes(texto)))
            .slice(0, 50));
        }
      } catch {
        setLista([]);
      } finally {
        setCargando(false);
      }
    }, 300);
    return () => clearTimeout(t);
  }, [q, visible, online]);

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <Pressable style={s.modalFondo} onPress={onClose}>
        <Pressable style={[s.modal, { paddingBottom: insets.bottom + Spacing.md, height: '80%' }]} onPress={() => {}}>
          <Text style={s.modalTitulo}>¿En qué prospecto la guardo?</Text>
          <TextInput style={s.input} placeholder="Buscar por nombre o teléfono" value={q} onChangeText={setQ} autoFocus placeholderTextColor={Colors.dark[400]} />
          {cargando && <ActivityIndicator color={Colors.gold[400]} style={{ marginTop: Spacing.md }} />}
          <ScrollView keyboardShouldPersistTaps="handled">
            {lista.map(c => (
              <TouchableOpacity key={c.id > 0 ? `s${c.id}` : `l${c._local_id}`} style={s.opcion} onPress={() => onElegir(c)}>
                <View style={{ flex: 1 }}>
                  <Text style={s.opcionText}>{c.nombre}</Text>
                  {c.id > 0 ? null : <Text style={s.pendienteText}>Pendiente de subir</Text>}
                </View>
                {c.telefono ? <Text style={s.opcionValor}>{c.telefono}</Text> : null}
              </TouchableOpacity>
            ))}
            {!cargando && lista.length === 0 && <Text style={s.ayuda}>Sin resultados.</Text>}
          </ScrollView>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

function Segmento({ opciones, valor, onChange }: { opciones: [string, string][]; valor: string; onChange: (v: string) => void }) {
  return (
    <View style={s.segmento}>
      {opciones.map(([v, label]) => (
        <TouchableOpacity key={v} style={[s.segOpcion, valor === v && s.segActiva]} onPress={() => onChange(v)} accessibilityRole="button" accessibilityState={{ selected: valor === v }}>
          <Text style={[s.segText, valor === v && s.segTextActiva]}>{label}</Text>
        </TouchableOpacity>
      ))}
    </View>
  );
}

function Campo({ label, valor, onChange, prefijo, compacto }: { label: string; valor: string; onChange: (v: string) => void; prefijo?: string; compacto?: boolean }) {
  return (
    <View style={{ marginTop: compacto ? Spacing.xs : Spacing.sm }}>
      <Text style={s.label}>{label}</Text>
      <View style={s.inputFila}>
        {prefijo ? <Text style={s.prefijo}>{prefijo}</Text> : null}
        <TextInput style={[s.input, { flex: 1 }]} value={valor} onChangeText={onChange} keyboardType="decimal-pad" placeholder="0" placeholderTextColor={Colors.dark[400]} accessibilityLabel={label} />
      </View>
    </View>
  );
}

function Fila({ label, valor }: { label: string; valor: string }) {
  return (
    <View style={s.resFila}>
      <Text style={s.resFilaLabel}>{label}</Text>
      <Text style={s.resFilaValor}>{valor}</Text>
    </View>
  );
}

const s = StyleSheet.create({
  screen:   { flex: 1, backgroundColor: Colors.cream[50] },
  topBar:   { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: Spacing.base, paddingBottom: Spacing.md, backgroundColor: Colors.white, borderBottomWidth: 1, borderBottomColor: Colors.cream[300] },
  backBtn:  { width: 40, height: 40, justifyContent: 'center' },
  topTitle: { fontSize: Typography.fontSize.base, fontWeight: Typography.fontWeight.semibold, color: Colors.dark[900] },
  body:     { padding: Spacing.base },

  sinSenal:     { flexDirection: 'row', gap: 8, backgroundColor: Colors.gold[50], borderRadius: Radius.md, borderWidth: 1, borderColor: Colors.gold[400], padding: Spacing.md, marginBottom: Spacing.md },
  sinSenalText: { flex: 1, fontSize: Typography.fontSize.sm, color: Colors.gold[700], lineHeight: 20 },

  chipProspecto:     { flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start', backgroundColor: Colors.gold[50], borderRadius: Radius.md, paddingVertical: 6, paddingHorizontal: Spacing.sm, marginBottom: Spacing.md },
  chipProspectoText: { color: Colors.gold[700], fontWeight: Typography.fontWeight.semibold, fontSize: Typography.fontSize.sm },

  ayudaCab:     { flexDirection: 'row', alignItems: 'center', gap: 6, paddingVertical: Spacing.sm },
  ayudaCabText: { flex: 1, fontSize: Typography.fontSize.sm, fontWeight: Typography.fontWeight.semibold, color: Colors.gold[700] },
  ayudaCaja:    { backgroundColor: Colors.gold[50], borderRadius: Radius.md, borderWidth: 1, borderColor: Colors.gold[400], padding: Spacing.md, marginBottom: Spacing.md, gap: Spacing.sm },
  ayudaPaso:    { flexDirection: 'row', gap: Spacing.sm },
  ayudaNum:     { width: 22, height: 22, borderRadius: 11, backgroundColor: Colors.dark[900], color: Colors.gold[400], textAlign: 'center', lineHeight: 22, fontSize: Typography.fontSize.xs, fontWeight: Typography.fontWeight.bold, overflow: 'hidden' },
  ayudaText:    { flex: 1, fontSize: Typography.fontSize.sm, color: Colors.dark[800], lineHeight: 20 },
  ayudaNota:    { fontSize: Typography.fontSize.xs, color: Colors.dark[600] },

  seccion: { fontSize: Typography.fontSize.xs, fontWeight: Typography.fontWeight.bold, color: Colors.dark[500], textTransform: 'uppercase', marginTop: Spacing.lg, marginBottom: Spacing.xs },
  segmento:      { flexDirection: 'row', backgroundColor: Colors.cream[100], borderRadius: Radius.md, padding: 4, marginTop: Spacing.xs },
  segOpcion:     { flex: 1, paddingVertical: Spacing.sm, borderRadius: Radius.sm, alignItems: 'center' },
  segActiva:     { backgroundColor: Colors.dark[900] },
  segText:       { fontSize: Typography.fontSize.sm, fontWeight: Typography.fontWeight.semibold, color: Colors.dark[700] },
  segTextActiva: { color: Colors.gold[400] },

  card:       { backgroundColor: Colors.white, borderRadius: Radius.md, borderWidth: 1, borderColor: Colors.cream[300], padding: Spacing.base, marginBottom: Spacing.sm },
  cardCab:    { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  cardTitulo: { fontSize: Typography.fontSize.base, fontWeight: Typography.fontWeight.bold, color: Colors.dark[900] },
  filaBotones:  { flexDirection: 'row', gap: Spacing.sm, marginTop: Spacing.sm },
  btnTalon:     { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, backgroundColor: Colors.gold[400], borderRadius: Radius.md, paddingVertical: Spacing.sm, minHeight: 44 },
  btnApagado:   { opacity: 0.45 },
  btnTalonText: { fontSize: Typography.fontSize.sm, fontWeight: Typography.fontWeight.bold, color: Colors.dark[900] },
  leyendo:      { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, marginTop: Spacing.sm },
  leyendoText:  { flex: 1, color: Colors.dark[600], fontSize: Typography.fontSize.sm },
  ayuda:        { fontSize: Typography.fontSize.xs, color: Colors.dark[500], marginTop: Spacing.sm },
  baseCalculada: { marginTop: Spacing.sm, fontSize: Typography.fontSize.sm, color: Colors.dark[600] },
  baseValor:     { fontWeight: Typography.fontWeight.bold, color: Colors.dark[900] },

  label:     { fontSize: Typography.fontSize.xs, color: Colors.dark[600], marginBottom: 2 },
  inputFila: { flexDirection: 'row', alignItems: 'center' },
  prefijo:   { fontSize: Typography.fontSize.base, color: Colors.dark[500], marginRight: 6 },
  input:     { borderWidth: 1, borderColor: Colors.cream[300], borderRadius: Radius.sm, backgroundColor: Colors.white, paddingHorizontal: Spacing.sm, paddingVertical: 10, fontSize: Typography.fontSize.base, color: Colors.dark[900] },
  fila2:     { flexDirection: 'row', gap: Spacing.sm },

  linkBtn:  { flexDirection: 'row', alignItems: 'center', gap: 6, paddingVertical: Spacing.sm, alignSelf: 'flex-start' },
  linkText: { fontSize: Typography.fontSize.sm, color: Colors.gold[700], fontWeight: Typography.fontWeight.semibold },

  btnOro:       { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: Spacing.sm, backgroundColor: Colors.gold[400], borderRadius: Radius.md, paddingVertical: Spacing.md, minHeight: 52, marginTop: Spacing.lg },
  btnOroText:   { fontSize: Typography.fontSize.base, fontWeight: Typography.fontWeight.bold, color: Colors.dark[900] },
  btnClaro:     { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: Spacing.xs, borderRadius: Radius.md, borderWidth: 1, borderColor: Colors.cream[300], paddingVertical: Spacing.md, marginTop: Spacing.sm, backgroundColor: Colors.white },
  btnClaroText: { fontSize: Typography.fontSize.sm, color: Colors.dark[700], fontWeight: Typography.fontWeight.semibold },

  resultado:    { backgroundColor: Colors.white, borderRadius: Radius.md, borderWidth: 1.5, borderColor: Colors.gold[400], padding: Spacing.base, marginTop: Spacing.lg },
  resEtiqueta:  { fontSize: Typography.fontSize.sm, color: Colors.dark[600] },
  resMonto:     { fontSize: 32, fontWeight: Typography.fontWeight.bold, color: Colors.dark[900], marginTop: 2 },
  resSub:       { fontSize: Typography.fontSize.sm, color: Colors.dark[600], marginBottom: Spacing.sm },
  liquidez:     { flexDirection: 'row', alignItems: 'center', gap: 6, borderRadius: Radius.sm, padding: Spacing.sm, marginVertical: Spacing.sm },
  liquidezOk:   { backgroundColor: '#dcfce7' },
  liquidezMal:  { backgroundColor: '#fee2e2' },
  liquidezText: { flex: 1, fontSize: Typography.fontSize.sm, color: Colors.dark[800] },
  resFila:      { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: Colors.cream[200] },
  resFilaLabel: { fontSize: Typography.fontSize.sm, color: Colors.dark[600], flex: 1 },
  resFilaValor: { fontSize: Typography.fontSize.sm, fontWeight: Typography.fontWeight.semibold, color: Colors.dark[900] },
  aviso:        { flexDirection: 'row', gap: 6, backgroundColor: Colors.gold[50], borderRadius: Radius.sm, padding: Spacing.sm, marginTop: Spacing.sm },
  avisoText:    { flex: 1, fontSize: Typography.fontSize.xs, color: Colors.gold[700] },
  nota:         { fontSize: Typography.fontSize.xs, color: Colors.dark[500], marginTop: 6 },

  modalFondo:  { flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'flex-end' },
  modal:       { backgroundColor: Colors.white, borderTopLeftRadius: Radius.lg, borderTopRightRadius: Radius.lg, padding: Spacing.base },
  modalTitulo: { fontSize: Typography.fontSize.lg, fontWeight: Typography.fontWeight.bold, color: Colors.dark[900], marginBottom: Spacing.sm },
  opcion:      { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: Spacing.md, borderBottomWidth: 1, borderBottomColor: Colors.cream[200], minHeight: 48 },
  opcionText:  { fontSize: Typography.fontSize.base, color: Colors.dark[800], flex: 1 },
  opcionValor: { fontSize: Typography.fontSize.sm, color: Colors.dark[500] },
  pendienteText: { fontSize: Typography.fontSize.xs, color: Colors.gold[700], marginTop: 2 },
});
