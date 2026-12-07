/**
 * Pantalla: Simulador de crédito FOVISSSTE (Mi FOVISSSTE, antes Tradicional)
 * Ruta: /simulador            → desde el inicio (al final se liga a un prospecto o se crea uno)
 *       /simulador?contactoId → desde un prospecto (se guarda ligado a él)
 *
 * Igual que la SOFOM: sueldo base = suma de los 5 seguros ISSSTE del talón ÷ 0.10625
 * (se suman las plazas); pago máximo = 35 % (30 % nómina + 5 % subcuenta); el monto
 * lo calcula el servidor con tasa, plazo y tope oficiales. El talón se puede
 * escanear con la cámara, subir en PDF o foto, o capturar a mano.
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
import {
  calcularSimulacion, getContactos, getParametrosSimulador, guardarSimulacion, leerTalon,
  type ParametrosSimulador,
} from '../src/services/api';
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

/** Concepto → etiqueta y clave en el talón ISSSTE. */
const SEGUROS: { clave: keyof SegurosPlaza; label: string; codigo: string; porcentaje: number }[] = [
  { clave: 'retiro',            label: 'Seguro de retiro',               codigo: '204A', porcentaje: 6.125 },
  { clave: 'salud_activo',      label: 'Salud trabajadores en activo',   codigo: '202A', porcentaje: 2.75 },
  { clave: 'salud_pensionados', label: 'Salud trabajadores pensionados', codigo: '202B', porcentaje: 0.625 },
  { clave: 'invalidez',         label: 'Invalidez y vida',               codigo: '204B', porcentaje: 0.625 },
  { clave: 'servicios',         label: 'Servicios sociales y culturales', codigo: '204C', porcentaje: 0.5 },
];
const FACTOR = 0.10625;

type PlazaTexto = Record<keyof SegurosPlaza, string>;
const plazaVacia = (): PlazaTexto => ({ retiro: '', salud_activo: '', salud_pensionados: '', invalidez: '', servicios: '' });
const num = (s: string): number | null => {
  const n = parseFloat(s.replace(/[$,\s]/g, ''));
  return Number.isFinite(n) ? n : null;
};
const pesos = (n: number) => `$${n.toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const basePlaza = (p: PlazaTexto) => SEGUROS.reduce((s, c) => s + (num(p[c.clave]) ?? 0), 0) / FACTOR;

export default function SimuladorScreen() {
  const insets = useSafeAreaInsets();
  const { contactoId, contactoNombre } = useLocalSearchParams<{ contactoId?: string; contactoNombre?: string }>();
  const idProspecto = contactoId ? Number(contactoId) : undefined;

  const [params, setParams]       = useState<ParametrosSimulador | null>(null);
  const [modalidad, setModalidad] = useState<'activo' | 'pensionado'>('activo');
  const [esquema, setEsquema]     = useState<'uma' | 'pesos'>('uma');
  const [plazas, setPlazas]       = useState<PlazaTexto[]>([plazaVacia()]);
  const [sinTalon, setSinTalon]   = useState(false);
  const [sueldoMensual, setSueldoMensual] = useState('');
  const [pension, setPension]     = useState('');
  const [subcuenta, setSubcuenta] = useState('');
  const [tasa, setTasa]           = useState('4');
  const [plazo, setPlazo]         = useState('30');
  const [edad, setEdad]           = useState('');

  const [leyendo, setLeyendo]       = useState(false);
  const [talones, setTalones]       = useState<{ plaza: number; lista: TalonLeido[] } | null>(null);
  const [calculando, setCalculando] = useState(false);
  const [resultado, setResultado]   = useState<ResultadoSimulador | null>(null);
  const [guardando, setGuardando]   = useState(false);
  const [buscador, setBuscador]     = useState(false);
  const [verAyuda, setVerAyuda]     = useState(!contactoId);

  useEffect(() => {
    getParametrosSimulador().then(p => { setParams(p); setTasa(String(p.tasas.uma.default)); }).catch(() => {});
  }, []);

  // Al cambiar de esquema se pone la tasa por defecto de ese esquema
  const cambiarEsquema = (e: 'uma' | 'pesos') => {
    setEsquema(e);
    if (params) setTasa(String(params.tasas[e].default));
    setResultado(null);
  };

  // ── Talón: cámara, archivo o captura ────────────────────────────────────────
  const aplicarTalon = (plaza: number, t: TalonLeido) => {
    setPlazas(prev => prev.map((p, i) => (i !== plaza ? p : SEGUROS.reduce((acc, c) => ({ ...acc, [c.clave]: t.seguros[c.clave] != null ? String(t.seguros[c.clave]) : '' }), plazaVacia()))));
    setTalones(null);
    setResultado(null);
    if (!t.completo) Alert.alert('Revisa los importes', 'No se leyeron los 5 seguros. Completa a mano los que falten.');
    else if (t.revisar) Alert.alert('Revisa los importes', 'Los seguros leídos no cuadran entre sí. Compáralos con el talón.');
  };

  const enviarTalon = async (plaza: number, uri: string, mime: string, nombre: string) => {
    setLeyendo(true);
    try {
      const lista = await leerTalon(uri, mime, nombre);
      if (lista.length === 1) aplicarTalon(plaza, lista[0]);
      else setTalones({ plaza, lista });
    } catch (e) {
      Alert.alert('No se pudo leer el talón', e instanceof Error ? e.message : 'Captura los importes a mano.');
    } finally {
      setLeyendo(false);
    }
  };

  const escanearTalon = async (plaza: number) => {
    try {
      if (DocumentScanner && RNImageToPdf) {
        const { scannedImages } = await DocumentScanner.scanDocument({ croppedImageQuality: 90, maxNumDocuments: 6 });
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
      const r = await ImagePicker.launchCameraAsync({ mediaTypes: ['images'], quality: 0.85 });
      if (r.canceled || !r.assets[0]) return;
      await enviarTalon(plaza, r.assets[0].uri, r.assets[0].mimeType ?? 'image/jpeg', r.assets[0].fileName ?? 'talon.jpg');
    } catch (e) {
      Alert.alert('Error al escanear', e instanceof Error ? e.message : '');
    }
  };

  const subirTalon = async (plaza: number) => {
    const r = await DocumentPicker.getDocumentAsync({ type: ['application/pdf', 'image/*'], copyToCacheDirectory: true });
    if (r.canceled || !r.assets?.[0]) return;
    const a = r.assets[0];
    await enviarTalon(plaza, a.uri, a.mimeType ?? 'application/pdf', a.name ?? 'talon.pdf');
  };

  const setSeguro = (plaza: number, clave: keyof SegurosPlaza, valor: string) => {
    setPlazas(prev => prev.map((p, i) => (i === plaza ? { ...p, [clave]: valor } : p)));
    setResultado(null);
  };

  // ── Calcular ────────────────────────────────────────────────────────────────
  const entrada = (): EntradaSimulador => ({
    modalidad,
    esquema,
    ...(modalidad === 'pensionado'
      ? { pension_mensual: num(pension) }
      : sinTalon
        ? { sueldo_base_mensual: num(sueldoMensual) }
        : { plazas: plazas.map(p => SEGUROS.reduce((acc, c) => ({ ...acc, [c.clave]: num(p[c.clave]) }), {} as SegurosPlaza)) }),
    subcuenta: num(subcuenta),
    tasa:      num(tasa),
    plazo:     num(plazo),
    edad:      num(edad),
  });

  const calcular = async () => {
    setCalculando(true);
    try {
      setResultado(await calcularSimulacion(entrada()));
    } catch (e) {
      Alert.alert('Revisa los datos', e instanceof Error ? e.message : '');
    } finally {
      setCalculando(false);
    }
  };

  // ── Guardar / ligar ─────────────────────────────────────────────────────────
  const guardarEn = async (id: number, nombre?: string) => {
    setGuardando(true);
    try {
      await guardarSimulacion(entrada(), id);
      setBuscador(false);
      Alert.alert('Simulación guardada', nombre ? `Quedó en el prospecto ${nombre}.` : 'Quedó en el prospecto.', [
        { text: 'Ver prospecto', onPress: () => router.replace(`/prospectos/${id}`) },
        { text: 'OK', style: 'cancel', onPress: () => router.back() },
      ]);
    } catch (e) {
      Alert.alert('No se pudo guardar', e instanceof Error ? e.message : '');
    } finally {
      setGuardando(false);
    }
  };

  const crearProspecto = async () => {
    setGuardando(true);
    try {
      const sim = await guardarSimulacion(entrada());
      router.push({ pathname: '/prospectos/nuevo', params: { simulacionId: String(sim.id) } });
    } catch (e) {
      Alert.alert('No se pudo guardar', e instanceof Error ? e.message : '');
    } finally {
      setGuardando(false);
    }
  };

  // ── Render ──────────────────────────────────────────────────────────────────
  const rango = params?.tasas[esquema];

  return (
    <KeyboardAvoidingView style={s.screen} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <View style={[s.topBar, { paddingTop: insets.top + 8 }]}>
        <TouchableOpacity onPress={() => router.back()} style={s.backBtn}>
          <Ionicons name="arrow-back" size={22} color={Colors.dark[700]} />
        </TouchableOpacity>
        <Text style={s.topTitle}>Simulador FOVISSSTE</Text>
        <View style={{ width: 40 }} />
      </View>

      <ScrollView contentContainerStyle={[s.body, { paddingBottom: insets.bottom + 40 }]} keyboardShouldPersistTaps="handled">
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
              'Toca «Tomar foto» o «Subir PDF o foto» con el talón de pago (el más reciente). Se llenan solos los 5 seguros del ISSSTE; si no, escríbelos: 204A, 202A, 202B, 204B y 204C, en la parte de descuentos.',
              'Si tiene más de una plaza, toca «Agregar otra plaza».',
              'Revisa tasa y plazo (vienen sugeridos) y, si lo sabes, el saldo de la subcuenta de vivienda.',
              'Toca «Calcular» y guarda el resultado en el prospecto.',
            ].map((t, i) => (
              <View key={i} style={s.ayudaPaso}>
                <Text style={s.ayudaNum}>{i + 1}</Text>
                <Text style={s.ayudaText}>{t}</Text>
              </View>
            ))}
            <Text style={s.ayudaNota}>El sueldo base y el pago máximo (35 %) se calculan igual que la SOFOM. El monto es un estimado: lo autoriza FOVISSSTE.</Text>
            <TouchableOpacity onPress={() => router.push('/ayuda')}>
              <Text style={s.linkText}>Ver la guía completa</Text>
            </TouchableOpacity>
          </View>
        )}

        <Segmento opciones={[['activo', 'Trabajador activo'], ['pensionado', 'Pensionado']]} valor={modalidad} onChange={v => { setModalidad(v as 'activo' | 'pensionado'); setResultado(null); }} />

        {modalidad === 'activo' ? (
          <>
            <Text style={s.seccion}>Sueldo base (del talón de pago)</Text>
            {sinTalon ? (
              <Campo label="Sueldo base mensual de cotización" valor={sueldoMensual} onChange={v => { setSueldoMensual(v); setResultado(null); }} prefijo="$" />
            ) : (
              plazas.map((p, i) => (
                <View key={i} style={s.card}>
                  <View style={s.cardCab}>
                    <Text style={s.cardTitulo}>{plazas.length > 1 ? `Plaza ${i + 1}` : 'Talón'}</Text>
                    {plazas.length > 1 && (
                      <TouchableOpacity onPress={() => { setPlazas(prev => prev.filter((_, j) => j !== i)); setResultado(null); }}>
                        <Ionicons name="trash-outline" size={20} color={Colors.dark[500]} />
                      </TouchableOpacity>
                    )}
                  </View>
                  <View style={s.filaBotones}>
                    <TouchableOpacity style={s.btnTalon} onPress={() => escanearTalon(i)} disabled={leyendo}>
                      <Ionicons name="camera" size={20} color={Colors.dark[900]} />
                      <Text style={s.btnTalonText}>Tomar foto</Text>
                    </TouchableOpacity>
                    <TouchableOpacity style={s.btnTalon} onPress={() => subirTalon(i)} disabled={leyendo}>
                      <Ionicons name="document-attach" size={20} color={Colors.dark[900]} />
                      <Text style={s.btnTalonText}>Subir PDF o foto</Text>
                    </TouchableOpacity>
                  </View>
                  {leyendo && <View style={s.leyendo}><ActivityIndicator color={Colors.gold[400]} /><Text style={s.leyendoText}>Leyendo el talón…</Text></View>}
                  <Text style={s.ayuda}>O escribe los importes de la quincena (sección de descuentos del ISSSTE):</Text>
                  {SEGUROS.map(c => (
                    <Campo key={c.clave} label={`${c.codigo} · ${c.label}`} valor={p[c.clave]} onChange={v => setSeguro(i, c.clave, v)} prefijo="$" compacto />
                  ))}
                  <Text style={s.baseCalculada}>Sueldo base quincenal: <Text style={s.baseValor}>{pesos(basePlaza(p))}</Text></Text>
                </View>
              ))
            )}
            {!sinTalon && plazas.length < 10 && (
              <TouchableOpacity style={s.linkBtn} onPress={() => setPlazas(prev => [...prev, plazaVacia()])}>
                <Ionicons name="add-circle-outline" size={18} color={Colors.gold[700]} />
                <Text style={s.linkText}>Agregar otra plaza</Text>
              </TouchableOpacity>
            )}
            <TouchableOpacity style={s.linkBtn} onPress={() => { setSinTalon(v => !v); setResultado(null); }}>
              <Ionicons name="swap-horizontal" size={18} color={Colors.gold[700]} />
              <Text style={s.linkText}>{sinTalon ? 'Usar los seguros del talón (exacto)' : 'No tengo el talón: escribir el sueldo base'}</Text>
            </TouchableOpacity>
          </>
        ) : (
          <>
            <Text style={s.seccion}>Pensión</Text>
            <Campo label="Pensión mensual" valor={pension} onChange={v => { setPension(v); setResultado(null); }} prefijo="$" />
          </>
        )}

        <Text style={s.seccion}>Crédito</Text>
        <Segmento opciones={[['uma', 'En UMA'], ['pesos', 'En pesos']]} valor={esquema} onChange={v => cambiarEsquema(v as 'uma' | 'pesos')} />
        <View style={s.fila2}>
          <View style={{ flex: 1 }}>
            <Campo label={`Tasa anual %${rango ? ` (${rango.min}–${rango.max})` : ''}`} valor={tasa} onChange={v => { setTasa(v); setResultado(null); }} />
          </View>
          <View style={{ flex: 1 }}>
            <Campo label="Plazo (años, máx. 30)" valor={plazo} onChange={v => { setPlazo(v); setResultado(null); }} />
          </View>
        </View>
        <Campo label="Saldo de la subcuenta de vivienda (opcional)" valor={subcuenta} onChange={v => { setSubcuenta(v); setResultado(null); }} prefijo="$" />
        <Campo label="Edad (opcional)" valor={edad} onChange={v => { setEdad(v); setResultado(null); }} />

        <TouchableOpacity style={s.btnOro} onPress={calcular} disabled={calculando || leyendo}>
          {calculando ? <ActivityIndicator color={Colors.dark[900]} /> : <Ionicons name="calculator" size={22} color={Colors.dark[900]} />}
          <Text style={s.btnOroText}>Calcular</Text>
        </TouchableOpacity>

        {resultado && (
          <View style={s.resultado}>
            <Text style={s.resEtiqueta}>Monto estimado del crédito</Text>
            <Text style={s.resMonto}>{pesos(resultado.monto_credito)}</Text>
            {resultado.subcuenta > 0 && (
              <Text style={s.resSub}>+ subcuenta {pesos(resultado.subcuenta)} = vivienda de hasta {pesos(resultado.valor_vivienda)}</Text>
            )}
            <Fila label={modalidad === 'pensionado' ? 'Pensión mensual' : 'Sueldo base mensual'} valor={pesos(resultado.sueldo_base_mensual)} />
            <Fila label={`Pago máximo (${resultado.porcentaje_pago} %)`} valor={`${pesos(resultado.pago_maximo_mensual)} / mes`} />
            <Fila label="Mensualidad" valor={`${pesos(resultado.mensualidad)} / mes`} />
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

      {/* Varios talones en el archivo: elegir cuál usar */}
      <Modal visible={!!talones} transparent animationType="slide" onRequestClose={() => setTalones(null)}>
        <Pressable style={s.modalFondo} onPress={() => setTalones(null)}>
          <Pressable style={[s.modal, { paddingBottom: insets.bottom + Spacing.md }]} onPress={() => {}}>
            <Text style={s.modalTitulo}>Encontramos {talones?.lista.length} talones</Text>
            <Text style={s.ayuda}>Elige cuál usar (normalmente el más reciente).</Text>
            {talones?.lista.map(t => (
              <TouchableOpacity key={t.pagina} style={s.opcion} onPress={() => aplicarTalon(talones.plaza, t)}>
                <Text style={s.opcionText}>{t.quincena ? `Quincena ${t.quincena}` : `Página ${t.pagina}`}</Text>
                <Text style={s.opcionValor}>{pesos(t.sueldo_base_quincenal)}</Text>
              </TouchableOpacity>
            ))}
          </Pressable>
        </Pressable>
      </Modal>

      <BuscadorProspecto visible={buscador} onClose={() => setBuscador(false)} onElegir={c => guardarEn(c.id, c.nombre)} />
    </KeyboardAvoidingView>
  );
}

function BuscadorProspecto({ visible, onClose, onElegir }: { visible: boolean; onClose: () => void; onElegir: (c: Contacto) => void }) {
  const insets = useSafeAreaInsets();
  const [q, setQ] = useState('');
  const [lista, setLista] = useState<Contacto[]>([]);
  const [cargando, setCargando] = useState(false);

  useEffect(() => {
    if (!visible) return;
    const t = setTimeout(() => {
      setCargando(true);
      getContactos({ q: q.trim() || undefined })
        .then(r => setLista(r.data))
        .catch(() => setLista([]))
        .finally(() => setCargando(false));
    }, 300);
    return () => clearTimeout(t);
  }, [q, visible]);

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <Pressable style={s.modalFondo} onPress={onClose}>
        <Pressable style={[s.modal, { paddingBottom: insets.bottom + Spacing.md, height: '80%' }]} onPress={() => {}}>
          <Text style={s.modalTitulo}>¿En qué prospecto la guardo?</Text>
          <TextInput style={s.input} placeholder="Buscar por nombre o teléfono" value={q} onChangeText={setQ} autoFocus placeholderTextColor={Colors.dark[400]} />
          {cargando && <ActivityIndicator color={Colors.gold[400]} style={{ marginTop: Spacing.md }} />}
          <ScrollView keyboardShouldPersistTaps="handled">
            {lista.map(c => (
              <TouchableOpacity key={c.id} style={s.opcion} onPress={() => onElegir(c)}>
                <Text style={s.opcionText}>{c.nombre}</Text>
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
        <TouchableOpacity key={v} style={[s.segOpcion, valor === v && s.segActiva]} onPress={() => onChange(v)}>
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
  btnTalonText: { fontSize: Typography.fontSize.sm, fontWeight: Typography.fontWeight.bold, color: Colors.dark[900] },
  leyendo:      { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, marginTop: Spacing.sm },
  leyendoText:  { color: Colors.dark[600], fontSize: Typography.fontSize.sm },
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
});
