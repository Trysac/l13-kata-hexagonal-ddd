# Kata hexagonal + DDD — un núcleo de KataJam, medido frente a un control en capas

> **Tesis:** los puertos permiten cambiar la entrega (REST, GraphQL, el navegador) y la
> persistencia (PGlite, memoria, PostgreSQL) sin tocar el dominio, y eso tiene un costo en líneas
> y archivos. Este repositorio construye el mismo contrato dos veces, hexagonal + DDD táctico y un
> control en capas clásico, aplica a ambos los mismos cinco cambios de negocio y publica lo que
> costó cada uno.

[English](README.md) · Licencia: MIT · Spec `spec-v1.0.0` · Validación local: `make ci` (no usa minutos de CI)

KataJam es una plataforma para organizar game jams: fases con plazos, tema oculto, equipos,
entregas versionadas con declaración de uso de IA, calificaciones ponderadas con conflictos de
interés y un ranking bayesiano que se publica una sola vez. El contrato (OpenAPI, AsyncAPI, SDL
de GraphQL, 46 escenarios Hurl, escenarios de cambio CS1-CS5) se incluye en modo de solo lectura
desde [`r2-katajam-spec`](vendor/katajam-spec/) en `spec-v1.0.0`.

> Las cifras valen para este dominio, este volumen y un PC de desarrollo local (Intel Core Ultra
> 7 258V, 8 vCPU, 32 GB, compartido con otros trabajos). Son corridas únicas; todavía no se
> publica la varianza.

## Demo en el navegador

El mismo dominio y los mismos casos de uso se ejecutan dentro de la pestaña del navegador: un
adaptador de service worker (`adapters/sw`) responde a `/api/v1/*` de su propio origen desde el
núcleo sobre el almacén en memoria, con una jam de semilla. Nada sale de la pestaña; al recargar
se reinicia. Pesa 41,7 KB gzip en total; la semilla se reproduce en unos 1,2 s. Por qué memoria y
no PGlite: [ADR-0006](docs/adr/0006-pglite-instead-of-docker-postgres.md).

Para probarla en local: `make demo` y luego `make demo-serve`, abrir `http://127.0.0.1:21320/`,
entrar como juez, abrir una entrega y votarla. Requiere Chrome/Edge 144+ o Firefox 139+
(Temporal). Demo pública: <https://kata-hexagonal-ddd.josemiguelgomez.dev>.

## Cómo ejecutarlo

| Comando | Qué hace |
|---|---|
| `make setup` | Instala dependencias, el binario fijado de Hurl y el hook `pre-push` |
| `make ci` | Formato, lint, tipos, los dos juegos de reglas de dependencias, pruebas unitarias, de propiedades y de contrato con cobertura, la suite de aceptación completa sobre ambas implementaciones, gitleaks, auditoría, OSV y Semgrep |
| `make server` | Servidor hexagonal en `127.0.0.1:21300` en modo de prueba (`STORE=memory` para el adaptador en memoria) |
| `make control` | Control en capas en `127.0.0.1:21310` en modo de prueba |
| `make conformance APP=hexagonal` · `APP=control` | Los 46 escenarios base y la comprobación en modo producción contra una implementación |
| `node scripts/conformance.ts --app hexagonal --suite all` | Suite base y los 13 archivos de escenarios de cambio, con validación de cada evento |
| `node scripts/kata-metrics.ts [--suite-timing]` | Recalcula `metrics/kata-metrics*.json` y `metrics/l13-comparison.json` |

Puertos: 21300 (kata), 21310 (control), 21320 (demo en el navegador), todos en `127.0.0.1`. No
se necesita Docker; la base de datos es PGlite (PostgreSQL compilado a WASM, ADR-0006). Requiere
Node 26 o posterior (el dominio usa el `Temporal` global).

## Arquitectura

```mermaid
flowchart LR
  subgraph Adaptadores primarios
    REST[REST · Fastify 5] --> UC
    GQL[GraphQL · Yoga 6] --> UC
    SW[Service worker · navegador] --> UC
  end
  subgraph Núcleo
    UC[application · casos de uso, puertos, permisos, vistas] --> DOM[domain · agregados, invariantes, eventos]
  end
  subgraph Adaptadores secundarios
    UC --> SQL[(SQL · Kysely sobre PGlite / PostgreSQL)]
    UC --> MEM[(Memoria)]
    UC --> OUT[Despachador del outbox] --> NOTI[Webhook HMAC · registro de correo · seudonimizador de caché]
  end
  CTRL[apps/control-layered · rutas → servicios → repositorios] -.mismo contrato, mismo esquema.-> SQL
  SHARED[packages/shared · chasis, tokens, esquema] -.solo técnico.-> REST
  SHARED -.-> CTRL
```

| Ruta | Papel |
|---|---|
| `packages/domain` | Agregados Jam, Team, Submission, Ballot, ResultSheet, WebhookSubscription, User; no importa nada fuera de sí |
| `packages/application` | Casos de uso, puertos secundarios, tabla de permisos, vistas; solo importa el dominio |
| `adapters/{rest,graphql,sw}` | Adaptadores primarios |
| `adapters/{sql,memory,notifications}` | Adaptadores secundarios; `sql` y `memory` pasan la misma suite de contrato de puertos |
| `apps/server` | Raíz de composición del servidor hexagonal |
| `apps/control-layered` | El control: rutas, servicios, repositorios Kysely, sin puertos |
| `packages/shared` | Plataforma técnica que usan ambos (ADR-0007) |

Las reglas se aplican en `make ci` con [`.dependency-cruiser.cjs`](.dependency-cruiser.cjs)
(nombres hexagonales) y [`.dependency-cruiser.clean.cjs`](.dependency-cruiser.clean.cjs)
(nombres de Clean Architecture, ADR-0003). Decisiones: [`docs/adr/`](docs/adr/).

## Hexagonal frente al control

Fuentes: `metrics/l13-comparison.json` y `metrics/kata-metrics*.json` (escritos por
`node scripts/kata-metrics.ts`; el commit figura bajo cada tabla generada),
`metrics/cs/cs1.json`…`cs5.json`
(escritos por `scripts/cs-measure.ts` a partir del diff de cada cambio). LOC = líneas de código
sin blancos ni líneas que solo son comentario; sin pruebas.

### Tamaño

<!-- readme-tables:size:start (generated by scripts/readme-tables.ts; do not edit) -->

|  | Hexagonal | Control |
|---|---|---|
| LOC de código, mismas funciones que el control (REST, SQL, memoria, outbox, webhooks) | 3.501 en 21 archivos | 2.204 en 11 archivos |
| Lo mismo, sin el adaptador en memoria (el control no tiene almacén en memoria) | 3.192 en 20 archivos | 2.204 en 11 archivos |
| de ellas dominio / aplicación | 1.124 / 756 | — (las reglas viven en 8 archivos de servicios, 1.145) |
| de ellas adaptadores / composición | 1.508 / 113 | rutas 385 · repositorios 606 · composición 68 |
| Adaptador GraphQL (el control no tiene) | 304 | — |
| "Ceremonia": puertos + mapeadores + vistas + cableado | **432** (101 + 126 + 92 + 113) | **162** (0 + 0 + 94 + 68) |
| Código de pruebas | 2.929 líneas en 13 archivos | 0 (solo la suite de aceptación) |
| Plataforma técnica compartida (la usan ambos) | 983 TS + 151 SQL | la misma |
| Violaciones de reglas de dependencias, ambos juegos | 0 | 0 |

<sub>Generado a partir de los archivos de métricas medidos en el commit `73c0465` (2026-11-21T08:34:55Z).</sub>

<!-- readme-tables:size:end -->

El adaptador y la demo del navegador se cuentan aparte en `metrics/l13-comparison.json`.

### Escenarios de cambio

<!-- readme-tables:change-scenarios:start (generated by scripts/readme-tables.ts; do not edit) -->

| CS | Cambio | Archivos hexagonal (+/−) | Archivos control (+/−) | Pruebas rotas (hex / control) | Contextos (hex / control) |
|---|---|---|---|---|---|
| CS1 | Criterio de uso de IA | 6 (+38/−8) | 3 (+25/−3) | 0 / 0 | evaluation, jams, submissions / evaluation, jams |
| CS2 | Peso del jurado según su tipo | 9 (+88/−27) | 4 (+52/−9) | 2 / 0 | evaluation, identity, jams / evaluation, jams |
| CS3 | Webhook firmado con HMAC | 9 (+352/−4) | 6 (+217/−3) | 0 / 0 | notifications / notifications |
| CS4 | Prórroga de plazo entre zonas horarias | 7 (+116/−3) | 3 (+93/−2) | 0 / 0 | jams / jams |
| CS5 | Borrado de participante (I9) | 9 (+177/−19) | 4 (+168/−12) | 2 / 0 | identity, teams / teams |
| **Total** |  | **40 (+771/−61)** | **20 (+555/−29)** | **4 / 0** |  |

Archivos hexagonales por capa en los 5 escenarios: dominio 12, aplicación 13, adaptadores 13, composición 2.

<sub>Generado a partir de los archivos de métricas medidos en el commit `73c0465` (2026-11-21T08:34:55Z).</sub>

<!-- readme-tables:change-scenarios:end -->

Los cambios de la plataforma compartida (esquema, chasis) se cuentan aparte en
cada `metrics/cs/*.json` y no se cargan a ninguno de los dos lados. Cada escenario lo aplicó un
agente escritor, primero el lado hexagonal, y pasó `make ci` al primer intento salvo CS5 (2
intentos).

### Otras mediciones

<!-- readme-tables:other:start (generated by scripts/readme-tables.ts; do not edit) -->

| Medición | Resultado | Fuente |
|---|---|---|
| Suite de aceptación completa (59 archivos, modo prueba y producción), hexagonal en memoria | 3,8 s | `metrics/l13-comparison.json` `acceptanceSuite` |
| Lo mismo, hexagonal en PGlite / control en PGlite | 12,7 s / 11,9 s | ídem |
| Pantalla "detalle de entrega", REST | 2 peticiones, 1.271 bytes de respuesta (555 son el SVG de portada generado) | `submissionDetailScreen` |
| Misma pantalla, GraphQL | 1 petición, 415 bytes de respuesta, 242 bytes de petición | ídem |
| p50 / p95 en proceso en ms, REST frente a GraphQL: mediana (IQR) de 5 ejecuciones de 200 pantallas secuenciales, sin red | 8,9 (IQR 0,5) / 12,6 (IQR 3,2) frente a 6,8 (IQR 0,3) / 10,3 (IQR 0,4) | ídem; no es una cifra de carga |
| Sentencias SQL de datos: detalle de entrega / página de jam con N entregas | 4 / 6 para N = 2 y 8 | `test/graphql-on-sql.test.ts` |
| Cobertura de líneas: dominio / aplicación / todo el lado hexagonal | 100,00 % / 91,67 % / 93,65 % | `metrics/l13-comparison.json` `coverage` |
| Puntuación de mutación del dominio (StrykerJS) | 93,44 % (784 detectados, 54 supervivientes, 1 sin cobertura) | `metrics/l13-comparison.json` `mutation` |
| CloudEvents validados en la suite completa | 473 por implementación, 14 de 14 tipos, 0 inválidos | `metrics/kata-metrics.json` `r2.conformance` |

<sub>Generado a partir de los archivos de métricas medidos en el commit `73c0465` (2026-11-21T08:34:55Z).</sub>

<!-- readme-tables:other:end -->

El p95 bajo carga, la RSS, el arranque en frío y el tamaño de imagen esperan a la fase Docker
(abajo); figuran en `pending` dentro de `metrics/kata-metrics.json`.

## Qué dicen las cifras

- **Las reglas encontraron un defecto real en el control el primer día.** dependency-cruiser
  reportó un ciclo entre servicios (`jam-service` ↔ `results-service`): en capas, nada impide que
  los servicios se llamen entre sí (devlog E105). El lado hexagonal no lo formó, en parte por
  construcción: su capa de aplicación es un único módulo de casos de uso que resuelve las
  consecuencias del cambio de fase, y el dominio no importa nada hacia fuera; las reglas prohíben
  las flechas hacia fuera, no los ciclos entre contextos dentro del dominio.
- **El beneficio se muestra, no se mide frente al control.** CS1-CS5 son cambios de reglas de
  negocio, así que miden el costo de los puertos. Cambiar la entrega (GraphQL, el navegador) y la
  persistencia (memoria, PGlite) se hizo solo en el lado hexagonal, sin tocar el dominio; el
  control nunca recibió esos adaptadores, así que su costo allí no está medido (ADR-0009).
- **El N+1 no era de GraphQL.** Al añadir GraphQL aparecieron un equipo por entrega, un usuario
  por miembro y una jam por fila, pero esos bucles estaban en los casos de uso que ya usaba REST.
  La corrección fue en los puertos (cargas por lotes), así que la recibieron ambos adaptadores
  (ADR-0005). La página de jam se queda en 6 sentencias, por encima de las 4 de la ficha, porque
  cada caso de uso vuelve a cargar la jam.
- **Cada cambio de negocio le costó al lado hexagonal cerca del doble de archivos y 1,4 veces las
  líneas.** La regla vive donde viven sus datos (CS1: la jam conoce los criterios, la entrega
  conoce el uso de IA, la papeleta pregunta a ambas) y cada campo nuevo atraviesa dominio,
  aplicación y el mapeo SQL. El control puso la regla de tipo de jurado de CS2 en `routes.ts`,
  junto a la del token de demo, porque no había servicio de usuarios: las capas permiten que una
  regla acabe en el controlador.
- **Las únicas pruebas rotas fueron los contratos de puertos del lado hexagonal**, cuando un objeto
  de valor ganó un campo (CS2 `judgeType`, CS5 `deleted`). El control no rompió ninguna porque no
  tiene pruebas propias; depende de la suite de aceptación, que ambos pasan. El lado hexagonal
  además añadió 1.032 líneas de pruebas en los cinco escenarios; el control, ninguna.
- **CS5 mostró que una caché es una proyección.** Al borrar un participante, su handle seguía en
  las respuestas idempotentes guardadas, incluidos los payloads JWT, en ambas implementaciones; lo
  encontró un verificador independiente (devlog E112). La corrección hexagonal es un notificador
  más sobre `ParticipantDeleted`; el control lo hace en la misma transacción.
- **La ceremonia es real y acotada:** 430 líneas de código de puertos, mapeadores, vistas y
  cableado frente a 162 en el control; a cambio, el mismo núcleo corre en memoria (3,8 s para toda
  la suite) y en PGlite (12,7 s) sin cambiar una línea del dominio.

## Cuándo NO usar hexagonal

- **CRUD sin reglas.** Si las peticiones van a tablas y vuelven, los puertos y los mapeadores son
  costo puro: aquí suman 430 líneas de código antes de cualquier regla.
- **Una sola persona con un plazo corto.** El control llegó a verde con la mitad de archivos por
  cambio. Su debilidad (reglas que acaban en los controladores, servicios que se llaman entre sí)
  aparece con el tiempo y con más personas, no en las primeras semanas.
- **Cuando nada va a cambiar la entrega ni la persistencia.** El beneficio medido aquí es que el
  mismo núcleo corre sobre REST, GraphQL, memoria, PGlite y el navegador. Si solo habrá una API
  REST sobre una base de datos, se paga la ceremonia y las pruebas de contrato rotas (4 en cinco
  cambios) sin usar lo que compran.
- Lo que las cifras **aún no** muestran: el costo de un cambio hecho por alguien nuevo en el
  código y el costo en ejecución bajo carga. Ambos siguen abiertos.

## Fase Docker

`make docker-phase` (2026-12-26, Linux): la suite de aceptación completa pasa en ambas
implementaciones sobre PostgreSQL 17 (compose), el contrato de puertos pasa sobre PostgreSQL con
Testcontainers, el notificador SMTP entrega a Mailpit y las trazas HTTP llegan a Jaeger.
`make docker-load` ejecuta la carga `judging-rush` (D4). Ejecutada completa sobre v1.1.0 (2026-12-29, 200
usuarios, mediana de cinco ejecuciones de 5 minutos): control por capas 142 peticiones/s, p95 1,79 s;
hexagonal 26,5 peticiones/s, p95 13,2 s. La causa está corregida en v1.1.1: en ejecuciones de 40 s el
lado hexagonal pasó de 45 a 117-144 peticiones/s y el p95 de 6,7-7,4 s a 1,8-2,2 s; la ejecución completa no
se ha repetido ([`evidence/2026-12-29/`](evidence/2026-12-29/README.md)). Una ejecución nocturna de 1.1.1 perdió
después el servidor hexagonal por quedarse sin memoria bajo carga, corregido en 1.1.2
([`evidence/2026-12-30/`](evidence/2026-12-30/README.md)). Los eventos entregados del outbox se borran pasados
`KATAJAM_OUTBOX_RETENTION_SECONDS` segundos (un día por defecto, 900 en `compose.yaml`). Estado y cifras:
[`odd/tasks/docker-phase.md`](odd/tasks/docker-phase.md).

## Más

[ADR](docs/adr/) · [Seguridad](SECURITY.md) · [Cambios](CHANGELOG.md) ·
[Despliegue](docs/deploy.md) · [Bitácora](devlog/journal.md) · Manifiestos
[`katajam.impl.yaml`](katajam.impl.yaml), [`katajam.impl.control.yaml`](katajam.impl.control.yaml)
