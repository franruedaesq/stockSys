export const KEYBOARD_SHORTCUTS = [
  { keys: 'F2', label: 'Enfocar teclado rápido' },
  { keys: 'F12', label: 'Cobrar pedido' },
  { keys: 'Ctrl+Z', label: 'Deshacer último gusto' },
  { keys: 'Click der.', label: 'Restar −1 en tarjeta' },
  { keys: '4 calm', label: 'Abreviatura inteligente' },
  { keys: '2c cri', label: '2 cajas en Remitos' },
  { keys: '3d hu', label: '3 docenas en Remitos' },
  { keys: 'Esc', label: 'Cerrar ventana / limpiar' }
];

export const GUIDE_MODULES = [
  {
    id: 'pos',
    title: 'Mostrador',
    shortDesc: 'Carga rápida por teclado o tarjetas, cobro, horno y salvavidas de stock.',
    iconName: 'ShoppingBag',
    audience: 'all',
    screenId: 'pos',
    pages: [
      {
        id: 'pos-keyboard',
        screenId: 'pos',
        screenLabel: 'Mostrador → Teclado rápido',
        title: 'Teclado rápido inteligente',
        summary: 'La forma más rápida de cargar pedidos cuando el cliente nombra varios gustos seguidos: escribí cantidad + letras + Enter y nunca se mueve la grilla de abajo.',
        screenshots: [
          {
            src: '/guide/pos-keyboard.jpg',
            caption: 'Dropdown flotante inteligente: reconoce "4 calm" como 4× Calamar sin empujar las tarjetas.'
          },
          {
            src: '/guide/pos-highqty.jpg',
            caption: 'Alerta de cantidad alta: si tipeás 33 en vez de 3, pide confirmar y sugiere el dígito corregido.'
          }
        ],
        options: [
          {
            title: 'Orden libre: "4 cri" o "cri 4"',
            desc: 'Escribí primero la cantidad o primero el código/nombre. Si ponés solo letras (ej. "hu"), suma 1.'
          },
          {
            title: 'Abreviaturas y tipeo apurado',
            desc: 'Reconoce secuencias ("4 calm" → Calamar), errores leves ("4 polol" → Pollo) y alias configurados.'
          },
          {
            title: 'Desambiguación automática',
            desc: 'Si dos gustos empatan (ej. "4 cala" → Calabresa / Calamar), resalta ambos para elegir con ↓ y Enter.'
          },
          {
            title: 'Restar y deshacer al instante',
            desc: 'Usá "-1 cri" para descontar o Ctrl+Z / Backspace (con barra vacía) para deshacer el último gusto cargado.'
          },
          {
            title: 'Confirmación de cantidades altas',
            desc: 'Configurable en Config → Mostrador (ej. avisar si supera 6, 12, 18 o 24 u.). Evita errores como 33 por 3.'
          },
          {
            title: 'Guía rápida con "?"',
            desc: 'El botón ? junto a la barra abre los códigos cortos en ventana flotante; clickear un gusto suma +1.'
          }
        ],
        tips: [
          'Apretá F2 en cualquier momento para volver el cursor a la barra de teclado rápido.',
          'Al empezar a escribir un número (ej. "4"), espera el gusto en estado neutro sin mostrar error rojo.'
        ]
      },
      {
        id: 'pos-cards',
        screenId: 'pos',
        screenLabel: 'Mostrador → Tarjetas por color',
        title: 'Tarjetas por color y modos de carga',
        summary: 'Grilla limpia agrupada por categoría con franja de color a la izquierda. Podés alternar entre modo Click rápido (+1) o Input directo desde Configuración.',
        screenshots: [
          {
            src: '/guide/pos-cards-click.jpg',
            caption: 'Modo Click rápido (+1): tocar la tarjeta suma 1 y despliega el control compacto [ − | cant | + ].'
          },
          {
            src: '/guide/pos-cards-input.jpg',
            caption: 'Modo Input directo: cada tarjeta muestra su caja "Cant. + ↵" para tipear cantidades exactas.'
          }
        ],
        options: [
          {
            title: 'Modo Click rápido (+1) — por defecto',
            desc: 'Click izquierdo suma +1, click derecho resta −1, y al tocar el número central se edita la cantidad directa.'
          },
          {
            title: 'Modo Input directo',
            desc: 'Pensado para quien prefiere escribir "6" + Enter dentro de la tarjeta. Permite elegir si repetir un gusto Suma o Reemplaza.'
          },
          {
            title: 'Filtros rápidos',
            desc: 'Filtrá por Todas, Seleccionados (aparece solo cuando hay ítems), ★ Top o cualquier categoría.'
          },
          {
            title: 'Mostrar u ocultar bloques',
            desc: 'Desde Config → Mostrador podés dejar solo Teclado rápido, solo Tarjetas o ambos, más la guía de códigos al pie.'
          }
        ],
        tips: [
          'El número gris suave en cada tarjeta indica el stock actual; solo se pinta en ámbar (bajo) o rojo (sin stock / negativo).'
        ]
      },
      {
        id: 'pos-checkout',
        screenId: 'pos',
        screenLabel: 'Mostrador → Ticket, Cobro y Horno',
        title: 'Cobro, pedidos en horno y ticket 80mm',
        summary: 'Panel lateral siempre visible con total, cocción, cliente/nota opcionales, cálculo de vuelto dinámico y seguimiento de pedidos en el horno.',
        screenshots: [
          {
            src: '/guide/pos-checkout.jpg',
            caption: 'Ticket lateral con "+ Cliente / Nota" desplegado y calculadora de billetes/vuelto en Efectivo.'
          },
          {
            src: '/guide/pos-oven.jpg',
            caption: 'Popover "En Horno" en el header: muestra minutos transcurridos y permite marcar como Listo.'
          },
          {
            src: '/guide/pos-receipt.jpg',
            caption: 'Vista previa de Comanda Horno y Ticket Cliente 80mm (POS80-CX).'
          }
        ],
        options: [
          {
            title: '4 medios de pago',
            desc: 'Efectivo (con 3 billetes sugeridos según el total y alerta si falta plata), Transferencia / QR, Tarjeta y Mixto.'
          },
          {
            title: 'Horneadas o Crudas',
            desc: 'Se elige en el ticket y se reinicia automáticamente a Horneadas tras cada venta para no heredar pedidos previos.'
          },
          {
            title: 'Cliente y Nota de horno plegables',
            desc: 'Usá "+ Cliente / Nota" solo cuando hace falta (ej. "Separar picantes"); si no se abre, el ticket queda más compacto.'
          },
          {
            title: 'Salvavidas: vender con stock en 0',
            desc: 'Si está activo en Config, avisa en rojo pero deja cobrar igual (deja stock negativo para regularizar luego en Stock).'
          },
          {
            title: 'Productos sin control de stock (Bebidas)',
            desc: 'Al marcar "Controla stock = OFF" en Catálogo, se venden libremente y suman a Caja sin descontar freezer.'
          }
        ],
        tips: [
          'Apretá F12 para cobrar al instante. Si la impresora física está activa y no falla, no bloquea la pantalla con modal.'
        ]
      }
    ]
  },
  {
    id: 'stock',
    title: 'Stock y Remitos',
    shortDesc: 'Freezer, ingreso por cajas/PDF/IA, conteo físico y pedido WhatsApp.',
    iconName: 'Package',
    audience: 'all',
    screenId: 'stock',
    pages: [
      {
        id: 'stock-overview',
        screenId: 'stock',
        screenLabel: 'Stock → Actual e Historial',
        title: 'Control de freezer, mermas e historial',
        summary: 'Mirá de un vistazo cuántas unidades hay en el freezer, cuáles están bajas o negativas, registrá mermas y revisá cada movimiento auditado.',
        screenshots: [
          {
            src: '/guide/stock-overview.jpg',
            caption: 'Tabla de stock con alerta roja arriba cuando alguna variedad quedó negativa por ventas sin ingreso.'
          },
          {
            src: '/guide/stock-history.jpg',
            caption: 'Historial detallado: muestra ingresos por cajas (cj×48), docenas, ventas, mermas, ajustes y anulaciones.'
          }
        ],
        options: [
          {
            title: 'Estados automáticos',
            desc: 'OK (verde), Bajo (ámbar), Agotada (rojo claro), Negativo (rojo fuerte) y Libre (productos sin control de stock).'
          },
          {
            title: 'Filtro "Bajo / Sin stock" y buscador',
            desc: 'Encontrás en 1 click qué variedades faltan o quedaron negativas tras usar el salvavidas del Mostrador.'
          },
          {
            title: 'Acciones rápidas por fila',
            desc: 'Íconos compactos: + (sumar/remito de ese gusto), − (merma por rotura/quemada) y ✎ (ajuste puntual).'
          }
        ],
        tips: [
          'Cada producto muestra al lado del nombre cuántas unidades trae su caja por defecto (ej. 48/cj).'
        ]
      },
      {
        id: 'stock-intake',
        screenId: 'stock',
        screenLabel: 'Stock → + Remito / Ingreso',
        title: 'Ingreso unificado de remitos (5 formas)',
        summary: 'Todas las entradas pasan por un borrador editable antes de guardarse en el freezer, para revisar cantidades, unidades y variedades sin errores.',
        screenshots: [
          {
            src: '/guide/stock-intake-keyboard.jpg',
            caption: 'Borrador editable con carga rápida por teclado ("2c cri", "3d hu") y override de unidades por caja.'
          },
          {
            src: '/guide/stock-intake-ai.jpg',
            caption: 'Pestaña Borrador IA: copiás el prompt con tu catálogo y pegás el JSON devuelto por tu propia IA ($0 API).'
          }
        ],
        options: [
          {
            title: '1. Teclado rápido (ideal papel)',
            desc: 'Escribí "2c cri" (2 cajas), "3d hu" (3 docenas) o "10u po" (10 unidades) + Enter para armar el remito completo en segundos.'
          },
          {
            title: '2. Lector de código de barras USB',
            desc: 'Activá "Lector USB": cada escaneo suma +1 caja (o la unidad por defecto elegida arriba).'
          },
          {
            title: '3. Plantillas de Caja Surtida',
            desc: 'Precargá una caja mixta configurada (ej. 12 Criolla + 12 Salteña + 12 Pollo + 12 Humita) en 1 click.'
          },
          {
            title: '4. Importar PDF digital / CSV offline ($0)',
            desc: 'Lee el texto de un remito PDF digital o archivo CSV sin internet ni IA, y marca en amarillo las líneas a revisar.'
          },
          {
            title: '5. Traé tu propia IA (ChatGPT / Gemini / Claude)',
            desc: 'Copiá el "Skill / Prompt" con tus códigos y u./caja; sacale foto al remito en papel o dictá por voz en tu IA y pegá el JSON.'
          },
          {
            title: 'Override de u./caja al vuelo',
            desc: 'Si ese día llegó una caja de 50 u. en vez de 48, cambiá el número ×48 directo en la fila del borrador.'
          }
        ],
        tips: [
          'Las líneas en rojo no encontraron coincidencia; las amarillas tienen duda y conviene confirmarlas en el desplegable antes de guardar.'
        ]
      },
      {
        id: 'stock-audit-reorder',
        screenId: 'stock',
        screenLabel: 'Stock → Conteo freezer / Pedido WhatsApp',
        title: 'Conteo físico (Día 0) y pedido por WhatsApp',
        summary: 'Herramientas para auditar todo el freezer en una sola planilla y calcular exactamente cuántas cajas pedir a la franquicia.',
        screenshots: [
          {
            src: '/guide/stock-audit.jpg',
            caption: 'Conteo masivo de freezer en Cajas + Sueltas mostrando diferencias (+/−) en vivo antes de aplicar.'
          },
          {
            src: '/guide/stock-reorder.jpg',
            caption: 'Calculadora de reposición con mensaje listo para pegar en WhatsApp.'
          }
        ],
        options: [
          {
            title: 'Conteo físico en Cajas + Sueltas',
            desc: 'Ingresá cuántas cajas cerradas y empanadas sueltas hay por gusto. Solo ajusta las filas donde escribiste conteo.'
          },
          {
            title: 'Dictado por voz con IA en el conteo',
            desc: 'Usá "Prompt IA" y "Pegar borrador IA" para contar en voz alta frente al freezer y volcar todo de una vez.'
          },
          {
            title: 'Pedido sugerido (7 / 10 / 14 días)',
            desc: 'Usa el stock objetivo manual si lo cargaste en Catálogo, o calcula el promedio de ventas de los últimos 14 días.'
          },
          {
            title: 'Editable antes de copiar',
            desc: 'Ajustá las cajas sugeridas y el texto de WhatsApp se actualiza en vivo para copiar con 1 click.'
          }
        ],
        tips: [
          'Hacé un Conteo freezer completo el primer día (Día 0) para que el sistema arranque alineado con la realidad de las heladeras.'
        ]
      }
    ]
  },
  {
    id: 'cash',
    title: 'Caja',
    shortDesc: 'Apertura, gastos, anulaciones, cierre con ticket 80mm y arqueo ciego.',
    iconName: 'Wallet',
    audience: 'all',
    screenId: 'cash',
    pages: [
      {
        id: 'cash-daily',
        screenId: 'cash',
        screenLabel: 'Caja → Turno activo y cierre',
        title: 'Turno, gastos, anulaciones y ticket 80mm',
        summary: 'Registrá el fondo inicial, gastos del turno, reimprimí tickets, anulá pedidos devolviendo stock y cerrá con cálculo automático de diferencia.',
        screenshots: [
          {
            src: '/guide/cash-open.jpg',
            caption: 'Vista de Caja abierta (Dueño): KPIs por medio de pago, gastos, lista de pedidos y botón Ticket cierre.'
          },
          {
            src: '/guide/cash-close.jpg',
            caption: 'Modal de cierre mostrando la diferencia (+ sobrante / − faltante) calculada en vivo.'
          }
        ],
        options: [
          {
            title: 'Gastos por categoría',
            desc: 'Proveedor, insumos, retiro, delivery u otro. Se descuentan automáticamente del efectivo esperado en cajón.'
          },
          {
            title: 'Reimpresión y anulación de pedidos',
            desc: 'Desde cada pedido podés reimprimir el ticket 80mm o anularlo (con permiso) eligiendo motivo; el stock vuelve solo al freezer.'
          },
          {
            title: 'Ticket de cierre 80mm',
            desc: 'Imprime en la POS80-CX el resumen completo del turno: ventas por medio, gastos, esperado, contado y diferencia.'
          }
        ],
        tips: [
          'Podés vender aunque la caja esté cerrada (el header muestra un chip amarillo "Caja cerrada · Abrir"), pero conviene abrirla para el arqueo.'
        ]
      },
      {
        id: 'cash-blind',
        screenId: 'cash',
        screenLabel: 'Caja → Arqueo ciego',
        title: 'Arqueo ciego para empleados',
        summary: 'Cuando está activo en Config → Mostrador, los empleados cuentan el cajón a ciegas sin ver el monto esperado ni la diferencia real.',
        screenshots: [
          {
            src: '/guide/cash-blind-emp.jpg',
            caption: 'Así ve la Caja un Empleado con Arqueo ciego activo: sin monto esperado, sin total de ventas ni diferencia.'
          }
        ],
        options: [
          {
            title: 'Seguridad real en pantalla y servidor',
            desc: 'Los valores esperados y la diferencia se ocultan tanto en la interfaz como en la respuesta de la API para el rol Empleado.'
          },
          {
            title: 'Historial completo para el Dueño',
            desc: 'El Dueño sigue viendo todo normalmente, el desvío exacto de cada cierre y puede imprimir el ticket 80mm.'
          }
        ],
        tips: [
          'Activá o desactivá esta opción cuando quieras desde Config → Mostrador → Módulos operativos.'
        ]
      }
    ]
  },
  {
    id: 'catalog',
    title: 'Catálogo',
    shortDesc: 'Productos, costos, u./caja, cajas surtidas, precios masivos y clonar carta.',
    iconName: 'BookOpen',
    audience: 'owner',
    screenId: 'catalog',
    pages: [
      {
        id: 'catalog-products',
        screenId: 'catalog',
        screenLabel: 'Catálogo → Productos y Categorías',
        title: 'Productos, costos, u./caja y Ocultar vs. Eliminar',
        summary: 'Administrá tu carta, ordená cómo aparecen en el Mostrador y configurá cada producto para remitos, consignación y análisis de freezer.',
        screenshots: [
          {
            src: '/guide/catalog-products.jpg',
            caption: 'Listado con orden ↑/↓, unidades por caja, costo franquicia, precio, Ocultar y Eliminar.'
          },
          {
            src: '/guide/catalog-product-modal.jpg',
            caption: 'Ficha del producto con switches de Consignación/Freezer y sección Avanzado (código de barras, alias).'
          }
        ],
        options: [
          {
            title: 'Unidades por caja (u./caja)',
            desc: 'Configurá el valor por defecto en cada Categoría (ej. Empanadas 48, Pizzas 10, Bebidas 6) y sobrescribilo en un producto si difiere.'
          },
          {
            title: 'Costo franquicia y Stock objetivo',
            desc: 'El costo se guarda como foto histórica en cada venta; el objetivo alimenta el pedido sugerido de WhatsApp.'
          },
          {
            title: 'Switches: Consignación / Freezer / Stock',
            desc: 'Ejemplo Bebidas propias: apagá Consignación y Ocupa freezer para no mezclarlas en la rendición ni en el análisis de heladeras.'
          },
          {
            title: 'Ocultar vs. Eliminar producto',
            desc: 'Solo se puede Eliminar un producto que nunca tuvo ventas. Si ya se vendió, usá Ocultar para no alterar reportes pasados.'
          },
          {
            title: 'Código de barras y Alias',
            desc: 'En Avanzado podés cargar el código para lector USB y sinónimos (ej. "muzza", "picante") para el teclado rápido.'
          }
        ],
        tips: [
          'Las flechas ↑/↓ cambian el orden real de los productos en las tarjetas del Mostrador.'
        ]
      },
      {
        id: 'catalog-tools',
        screenId: 'catalog',
        screenLabel: 'Catálogo → Precios, Cajas Surtidas y JSON',
        title: 'Precios/Costos masivos, Cajas Surtidas y Clonar Local',
        summary: 'Actualizá listas enteras en segundos con vista previa, armá plantillas de cajas mixtas y cloná la carta entre sucursales.',
        screenshots: [
          {
            src: '/guide/catalog-bulk.jpg',
            caption: 'Actualización masiva permitiendo elegir entre Precio de venta o Costo franquicia con vista previa.'
          },
          {
            src: '/guide/catalog-boxes.jpg',
            caption: 'Plantillas de Cajas Surtidas listas para cargar en 1 click desde Remitos.'
          }
        ],
        options: [
          {
            title: 'Actualización masiva de Precios o Costos',
            desc: 'Elegí Precio de venta o Costo franquicia, filtrá por categoría o valor actual, y aplicá monto fijo, % redondeado o suma ($).'
          },
          {
            title: 'Plantillas de Caja Surtida',
            desc: 'Definí la mezcla fija de una caja surtida (ej. 12 Criolla + 12 Salteña + 12 Pollo + 12 Humita) para agilizar ingresos.'
          },
          {
            title: 'Promos opcionales',
            desc: 'Creá reglas por docena o media docena (% desc., $ menos c/u o total fijo) y activalas o desactivalas con un switch.'
          },
          {
            title: 'Exportar / Importar Catálogo (JSON)',
            desc: 'Cloná categorías, productos, códigos, alias, precios y cajas surtidas en otro local sin borrar el stock existente.'
          }
        ],
        tips: [
          'Usá siempre "Vista previa" antes de aplicar un aumento masivo para revisar cada producto afectado.'
        ]
      }
    ]
  },
  {
    id: 'reports',
    title: 'Reportes',
    shortDesc: 'Resumen, balance de stock, rendición a franquicia y rotación de freezer.',
    iconName: 'BarChart3',
    audience: 'owner',
    screenId: 'reports',
    pages: [
      {
        id: 'reports-overview',
        screenId: 'reports',
        screenLabel: 'Reportes → Resumen',
        title: 'Resumen de ventas y balance de stock',
        summary: 'Consultá ingresos, ticket promedio, gastos, medios de pago, ranking de variedades y balance de stock por cualquier rango de fechas.',
        screenshots: [
          {
            src: '/guide/reports-overview.jpg',
            caption: 'Resumen mensual con KPIs, ranking visual, balance de stock y exportación CSV para Excel.'
          }
        ],
        options: [
          {
            title: 'Filtros rápidos',
            desc: 'Presets de Hoy, 7 días, Este mes o rango manual de fechas.'
          },
          {
            title: 'Exportación CSV lista para Excel',
            desc: 'Descargá Stock CSV y Ventas CSV con codificación UTF-8 (acentos correctos) y separador punto y coma (;).'
          }
        ],
        tips: [
          'En el balance de stock, los ceros se atenúan en gris para que resalten rápido las mermas y ajustes.'
        ]
      },
      {
        id: 'reports-consignment',
        screenId: 'reports',
        screenLabel: 'Reportes → Rendición a Franquicia',
        title: 'Rendición a franquicia (Consignación)',
        summary: 'Calcula exactamente cuánto rendir a la franquicia y cuál es tu ganancia limpia, excluyendo bebidas propias y respetando costos históricos.',
        screenshots: [
          {
            src: '/guide/reports-consignment.jpg',
            caption: 'Pestaña Rendición a Franquicia con ventas netas, mermas, diferencias de conteo y CSV dedicado.'
          }
        ],
        options: [
          {
            title: 'Costo histórico inmutable',
            desc: 'Cada venta guarda el costo que tenía el producto ese día: si aumentan el costo a mitad de mes, las ventas previas no cambian.'
          },
          {
            title: 'Solo productos en consignación',
            desc: 'Excluye automáticamente bebidas y productos marcados como propios.'
          },
          {
            title: 'Ocultable desde Config',
            desc: 'Si usás StockSys en otro local que no trabaja por consignación, apagá "Modo Consignación" en Config → Mostrador.'
          }
        ],
        tips: [
          'Exportá "Rendición CSV" a fin de mes para compartir el detalle exacto con la franquicia.'
        ]
      },
      {
        id: 'reports-freezer',
        screenId: 'reports',
        screenLabel: 'Reportes → Rotación y Freezer',
        title: 'Rotación y espacio de freezer',
        summary: 'Descubrí qué gustos vuelan y cuáles ocupan lugar sin venderse, expresado en unidades, cajas y días de cobertura.',
        screenshots: [
          {
            src: '/guide/reports-freezer.jpg',
            caption: 'Análisis de freezer excluyendo bebidas, con semáforo de rotación y cobertura en días/semanas.'
          }
        ],
        options: [
          {
            title: 'Semáforo automático',
            desc: 'Alta rotación (≥8% de la venta), Media (3–8%), Baja rotación (<3%) y Sin ventas.'
          },
          {
            title: 'Cobertura en días y semanas',
            desc: 'Estima cuántos días te dura el stock actual al ritmo de venta del período elegido.'
          },
          {
            title: 'Excluye bebidas',
            desc: 'Solo incluye productos con "Ocupa freezer = ON" para decidir qué gustos reducir al sumar pizzas.'
          }
        ],
        tips: [
          'Usá un rango de 30 días para detectar tendencias reales antes de cambiar las variedades del freezer.'
        ]
      },
      {
        id: 'reports-intelligence',
        screenId: 'reports',
        screenLabel: 'Reportes → Inteligencia',
        title: 'Inteligencia del Local (100% local · $0)',
        summary: 'Mapa de calor por día y franja horaria, tendencia mensual, recomendaciones de freezer, impacto de eventos del día y prompt listo para tu IA.',
        screenshots: [
          {
            src: '/guide/reports-intelligence.jpg',
            caption: 'Panel Inteligencia con comparativa mensual, mapa de calor, alertas de freezer y eventos del día.'
          }
        ],
        options: [
          {
            title: 'Mapa de calor (Día × Franja horaria)',
            desc: 'Detectá en segundos los días y turnos pico para reforzar producción o promociones en horas flojas.'
          },
          {
            title: 'Eventos del día',
            desc: 'Etiquetá fechas con "Partido en el club", "Lluvia", "Feriado", "Semana Santa / Pascua" o texto libre para comparar contra días normales.'
          },
          {
            title: 'Recomendaciones de freezer y clientes top',
            desc: 'Sugiere qué gustos subir de objetivo, cuáles ceder espacio y muestra el ranking de clientes más frecuentes.'
          },
          {
            title: 'Copiar análisis para tu IA ($0)',
            desc: 'Genera un resumen estructurado con tus métricas reales para pegar en ChatGPT, Gemini o Claude.'
          }
        ],
        tips: [
          'Todo el cálculo corre 100% en tu PC sin usar internet ni pagar APIs.'
        ]
      }
    ]
  },
  {
    id: 'printer',
    title: 'Impresora POS80-CX',
    shortDesc: 'Asistente automático LAN/USB, calibración, driver silencioso y tickets 80mm.',
    iconName: 'Printer',
    audience: 'owner',
    screenId: 'settings',
    settingsTab: 'printer',
    pages: [
      {
        id: 'printer-setup',
        screenId: 'settings',
        settingsTab: 'printer',
        screenLabel: 'Config → Impresora',
        title: 'Asistente POS80-CX y modos de impresión',
        summary: 'Conectá la impresora térmica de 80mm sin editar código: escanea LAN :9100 y USB en paralelo, prueba métodos y calibra tildes/ancho/corte en 1 solo ticket.',
        screenshots: [
          {
            src: '/guide/config-printer.jpg',
            caption: 'Configuración de impresora con selector de modo, opciones de comanda/ticket y vista previa 80mm.'
          },
          {
            src: '/guide/config-printer-wizard.jpg',
            caption: 'Asistente de conexión en 3 pasos: buscar impresora, imprimir calibración única y guardar.'
          }
        ],
        options: [
          {
            title: 'Modo Vista Previa',
            desc: 'No imprime papel; muestra el ticket en pantalla para probar o si no hay impresora conectada.'
          },
          {
            title: 'Modo LAN (:9100) — recomendado',
            desc: 'Envía comandos ESC/POS directo por red local sin depender de drivers de Windows.'
          },
          {
            title: 'Modo USB RAW',
            desc: 'Impresión térmica instantánea por cable USB usando la impresora instalada en Windows.'
          },
          {
            title: 'Plan C: Driver Windows (silencioso)',
            desc: 'Si un driver GDI o antivirus bloquea RAW, Electron imprime el ticket HTML de 80mm en silencio sin diálogo y con acentos perfectos.'
          },
          {
            title: 'Calibración en 1 solo ticket',
            desc: 'Imprime las 3 líneas de tildes (CP858 / CP850 / WPC1252), regla de ancho (42 vs 48 col.) y corte para elegir visualmente.'
          }
        ],
        tips: [
          'Usá "Asistente de conexión" la primera vez en el local: en 1 minuto queda guardada la configuración definitiva en la base de datos.'
        ]
      },
      {
        id: 'shop-ticket',
        screenId: 'settings',
        settingsTab: 'shop',
        screenLabel: 'Config → Local y Ticket',
        title: 'Datos del local y encabezado / pie del ticket',
        summary: 'Personalizá el nombre de la empresa, dirección, teléfono, Instagram y textos multilínea de encabezado y pie con vista previa 80mm en vivo.',
        screenshots: [
          {
            src: '/guide/config-shop.jpg',
            caption: 'Edición centralizada del local con vista previa exacta del comprobante no fiscal.'
          }
        ],
        options: [
          {
            title: 'Nombre dinámico',
            desc: 'Se refleja en el login por PIN, la barra superior, el título de la ventana y los tickets impresos.'
          },
          {
            title: 'Encabezado y Pie multilínea',
            desc: 'Escribí varias líneas (ej. horarios, promo en Instagram o "Delivery propio") y se centran automáticamente en 80mm.'
          }
        ],
        tips: [
          'En Config → Impresora podés elegir por separado si la comanda de horno muestra o no el nombre del local y los precios.'
        ]
      }
    ]
  },
  {
    id: 'settings',
    title: 'Config, Usuarios y Día 0',
    shortDesc: 'Módulos operativos, permisos por usuario, backups, updates y reinicio Día 0.',
    iconName: 'Settings',
    audience: 'owner',
    screenId: 'settings',
    settingsTab: 'pos',
    pages: [
      {
        id: 'config-pos-users',
        screenId: 'settings',
        settingsTab: 'pos',
        screenLabel: 'Config → Mostrador y Usuarios',
        title: 'Módulos operativos, PINs y permisos',
        summary: 'Adaptá StockSys al estilo de trabajo de cada local y controlá qué puede hacer cada empleado con permisos individuales.',
        screenshots: [
          {
            src: '/guide/config-pos.jpg',
            caption: 'Config → Mostrador: bloques visibles, modo de tarjetas, alerta de cantidad y los 3 módulos operativos.'
          },
          {
            src: '/guide/config-users.jpg',
            caption: 'Config → Usuarios: PIN de 4 a 6 dígitos y permisos granulares por empleado.'
          }
        ],
        options: [
          {
            title: 'Modo Consignación / Franquicia',
            desc: 'Muestra u oculta la pestaña Rendición a Franquicia en Reportes.'
          },
          {
            title: 'Permitir vender con stock en 0',
            desc: 'Evita trabar ventas si se olvidaron cargar una caja; deja stock negativo y alerta en Stock.'
          },
          {
            title: 'Arqueo ciego para empleados',
            desc: 'Oculta monto esperado y diferencia al rol Empleado tanto en pantalla como en API.'
          },
          {
            title: 'Permisos por empleado',
            desc: 'Por cada usuario podés habilitar: cargar stock/mermas, anular pedidos y configurar el Mostrador.'
          }
        ],
        tips: [
          'Los switches de Config → Mostrador se guardan automáticamente apenas los tocás.'
        ]
      },
      {
        id: 'settings-modules',
        screenId: 'settings',
        settingsTab: 'modules',
        screenLabel: 'Config → Módulos opcionales',
        title: 'Módulos opcionales de expansión (OFF por defecto)',
        summary: 'Módulos listos para activar únicamente si un local los necesita, sin recargar el Mostrador.',
        screenshots: [
          {
            src: '/guide/config-modules.jpg',
            caption: 'Config → Módulos opcionales: organizados por categoría, todos arrancan apagados por defecto.'
          }
        ],
        options: [
          {
            title: 'Múltiples cuentas de cobro · Modo gratis ($0)',
            desc: 'Cargá 2 o más cuentas con Alias, CBU/CVU, tope mensual opcional y QR estático. Imprime los datos y el QR en el ticket POS80-CX.'
          },
          {
            title: 'Lector de código de barras USB',
            desc: 'Habilita el campo de código de barras en Catálogo, escaneo directo en la barra rápida del Mostrador (+1 u.) y modo lector en Remitos.'
          },
          {
            title: 'Canales de venta y Venta por peso (Kg)',
            desc: 'Canales (Mostrador, WhatsApp, PedidosYa) con recargo/desc. (%) y decimales (ej. 0.5 kg) solo en productos marcados como Kg.'
          },
          {
            title: 'Resumen WhatsApp, Chips rápidos y Encargos',
            desc: 'Copiá el cierre de caja para WhatsApp, agregá etiquetas de 1 click en notas de horno y gestioná pedidos programados con alerta ≤ 20 min.'
          },
          {
            title: 'Turnero de pantalla (/turnero)',
            desc: 'Ruta pública local sin PIN con QR para abrir en TV/tablet del mismo Wi-Fi mostrando EN HORNO y LISTO PARA RETIRAR.'
          },
          {
            title: 'Clientes, Cuenta corriente y Combos',
            desc: 'Libreta con "Lo de siempre" y sellos locales, deuda pendiente por proveedor en Stock y combos armables descontando stock real.'
          },
          {
            title: 'Próximamente — Fase Pro',
            desc: 'Estructura local preparada para Facturación ARCA (Factura C) y Mercado Pago QR Dinámico (desactivados hasta conectar credenciales).'
          }
        ],
        tips: [
          'Mientras cada módulo esté apagado, no muestra ningún botón, columna ni campo extra en el Mostrador.'
        ]
      },
      {
        id: 'config-system',
        screenId: 'settings',
        settingsTab: 'system',
        screenLabel: 'Config → Sistema',
        title: 'Backups, actualizaciones y reinicio Día 0',
        summary: 'Protegé tus datos con backups automáticos, actualizá StockSys sin perder ventas y limpiá pruebas antes de arrancar en serio.',
        screenshots: [
          {
            src: '/guide/config-system.jpg',
            caption: 'Config → Sistema con backups, buscador de actualizaciones y los 2 modos de reinicio (Día 0 / Catálogo vacío).'
          }
        ],
        options: [
          {
            title: 'Backups automáticos, carpeta espejo y soporte',
            desc: 'Copia automática diaria, al cerrar caja y antes de cada migración/update. Podés sumar una carpeta espejo (Drive/OneDrive/Pendrive) y abrir backups/logs en 1 click.'
          },
          {
            title: 'Asistente de bienvenida y rescate de PIN',
            desc: 'Relanzá el asistente de 3 pasos para un local nuevo. Si olvidás el PIN de Dueño, creá un archivo vacío reset-owner-pin.txt en la carpeta de datos y reiniciá StockSys.'
          },
          {
            title: 'Auto-actualización (Windows .exe)',
            desc: 'Al haber internet, StockSys descarga nuevas versiones de GitHub Releases en segundo plano y las aplica al reabrir.'
          },
          {
            title: 'Limpiar pruebas (Día 0)',
            desc: 'Borra pedidos, cajas, gastos y movimientos de prueba y pone stock en 0. Conserva productos, precios, PINs e impresora calibrada.'
          },
          {
            title: 'Empezar catálogo vacío',
            desc: 'Borra también categorías, productos, promos y cajas surtidas para cargar un negocio distinto desde cero (no vuelve a precargar empanadas).'
          }
        ],
        tips: [
          'Ambos reinicios piden tu PIN de Dueño y guardan un backup .db automático antes de borrar nada.'
        ]
      }
    ]
  }
];
