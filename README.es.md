<div align="center">

![Enterprise AI QA Platform Banner](./docs/assets/banner.svg)

# Enterprise AI QA

**Plataforma Empresarial de Pruebas Autónomas con Personas IA y Autorreparación (V4.0)**

🌐 [English](./README.md) | [简体中文](./README.zh-CN.md) | [繁體中文](./README.zh-TW.md) | [日本語](./README.ja.md) | [한국어](./README.ko.md) | **Español** | [Français](./README.fr.md) | [Deutsch](./README.de.md)

[![Release](https://img.shields.io/badge/release-v4.0.0-10b981?style=flat-square)](https://github.com/Lijiaxu1004/enterprise-ai-qa/releases/tag/v4.0.0)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.7%20Strict-3178c6?style=flat-square&logo=typescript&logoColor=white)](./tsconfig.base.json)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D20-339933?style=flat-square&logo=node.js&logoColor=white)](./package.json)
[![Docker](https://img.shields.io/badge/Docker-GHCR%20Ready-2496ed?style=flat-square&logo=docker&logoColor=white)](./deploy/docker-compose.platform.yml)
[![Tests](https://img.shields.io/badge/Tests-74%2F74%20Passing-22c55e?style=flat-square)](#-inicio-rápido-en-5-minutos)
[![License](https://img.shields.io/badge/License-MIT-f59e0b?style=flat-square)](./LICENSE)

[Inicio Rápido](#-inicio-rápido-en-5-minutos) · [Arquitectura](#%EF%B8%8F-arquitectura-del-sistema) · [Comparativa](#-por-qué-enterprise-ai-qa) · [Protocolo GitOps](#-protocolo-github-gitops) · [Especificaciones](./docs/README.md)

</div>

---

## 🚀 Novedades (V2.0 – V4.0)

| Versión | Capacidades principales añadidas |
| :--- | :--- |
| **V4.0** | **Arquitectura de Agente Autónomo**: `ReActAgentLoop` + `ToolRegistry` (aislamiento L1/L2/L3), `ReActCodingAgentAdapter` investigador de repositorios, memoria persistente `ProjectMemoryStore`, coordinación `AgentSwarmCoordinator` y pausa/reanudación `waiting_human` en `/workbench`. |
| **V3.0** | **Rastreo completo y bucle en un clic**: descubrimiento `discoverRoutes`, inicio de sesión SPA con `sessionStorage`, resolución difusa de selectores y lista de cobertura en Vista 2. |
| **V2.x** | **Visión multimodal, CLI `fix` y Workbench Web**: auditoría visual en Critic/Judge (`v2.0`), consola `/workbench` sin login (`v2.1`), `ai-qa fix` (`v2.2`) y panel de auto-reparación en Vista 3 (`v2.3`). |

Consulta [CHANGELOG.md](./CHANGELOG.md) para el historial completo.

---

## 💡 Descripción General

**Enterprise AI QA** es una plataforma **autoalojada de control de calidad autónomo y autorreparación** diseñada para equipos de ingeniería en **PC Web, Mobile H5 y APIs de Backend**.

A diferencia de los frágiles scripts E2E tradicionales o los prototipos de IA que espían el código fuente y generan avalanchas de falsos positivos, esta plataforma ofrece **aislamiento físico, eliminación determinista de ruido en 7 etapas, reparación protegida y GitOps nativo**:

- **Exploración de Caja Negra Sin Trampas**: `Tester-Bot` se ejecuta en un sandbox sin código fuente adoptando 5 perfiles realistas de usuario (usuario móvil impaciente, principiante, PM exigente, probador de entradas maliciosas y auditor de privilegios). Antes de cada acción declara su `expect` y recopila pruebas verificables (capturas, Playwright Trace, HAR, errores de consola, geometría DOM y sondas de BD de solo lectura).
- **Pipeline de Filtrado de Ruido en 7 Etapas (S1–S7)**: Cada hallazgo candidato atraviesa **S1 Puerta de Evidencia → S2 Filtro de Guardrails → S3 Verificación de Señales Objetivas → S4 Juez Independiente Multiproveedor (con bloqueo anti-escalado en código) → S5 Reproducción Determinista 2x → S6 Agrupación Semántica y por Huella → S7 Puntuación de Preparación Comercial**.
- **Autonomía Gradual (L1 → L2 → L3)**: Adóptalo al ritmo de tu equipo — **L1** (pruebas ciegas + informes/Issues), **L2** (diagnóstico de causa raíz de solo lectura entre repositorios) o **L3** (reparación autónoma Ralph Loop + `ScopeGuard` + regresión de cero tokens + Draft PR).
- **GitHub Pesado · Web Ligera**: Todo se gestiona mediante etiquetas de PR (`ai-qa:L1/L2/L3`) y comandos `/ai-qa`. Incluye un **Visor de Informes de 4 Vistas** de solo lectura (`:ro`) y sin inicio de sesión para revisar líneas temporales, comparadores visuales Antes/Después y auditorías de regresión.

---

## 🆚 ¿Por qué Enterprise AI QA?

| Dimensión | Scripts E2E Tradicionales | Demos IA Simples | **Enterprise AI QA (V4.0)** |
| :--- | :--- | :--- | :--- |
| **Mantenimiento** | Los selectores fallan en cada cambio UI | Prompts inestables y bucles infinitos | Doble localizador + caché de anclas + atribución en 3 categorías |
| **Falsos Positivos** | Solo aserciones manuales | P0 alucinados y ruido subjetivo | **Pipeline S1–S7** + Juez Independiente + reproducción 2x |
| **Seguridad y Antitrampas** | Sin bucle de reparación | Riesgo de borrar tests para aprobar | **Sandbox sin salida a internet** + `FixTicket` saneado + `ScopeGuard` (6 reglas) |
| **Prevención de Regresiones** | Pruebas escritas a mano | Quema tokens en cada iteración | Exporta scripts Playwright/API de **cero tokens** alojados en la plataforma |
| **Modelos y Presupuesto** | N/A | Claves expuestas y gasto sin límite | `model-gateway` de 5 niveles (**DeepSeek** / Claude / Gemini / OpenAI) + **corte HTTP 402** |
| **Flujo de Entrega** | Portales pesados de QA | Logs desechables en CLI | **GitOps Nativo** (etiquetas, comandos, Draft PR) + **Web de Solo Lectura** |

---

## 🏗️ Arquitectura del Sistema

```mermaid
flowchart LR
    subgraph GH["Repositorio GitHub (Plano de Control GitOps)"]
        PR["PR Labels (ai-qa:L1/L2/L3)<br/>/ai-qa run|resume|ignore|stop"]
        RUN["Self-Hosted Runner<br/>(Sin puertos públicos entrantes)"]
    end

    subgraph PLAT["Plataforma Autoalojada (deploy/docker-compose.platform.yml)"]
        ORCH["orchestrator-service<br/>Máquina de estados · Cola prioritaria · Guarda 85% disco"]
        PG[("PostgreSQL 16<br/>Recuperación tras fallos")]
        GW["model-gateway<br/>Tokens efímeros · Multi-LLM · Corte 402"]
        JAN["janitor-daemon<br/>Limpieza de contenedores y artefactos"]
        WEB["report-web (Montaje :ro)<br/>Visor de Aceptación de 4 Vistas"]
    end

    subgraph SANDBOX["Sandbox Aislado por Ejecución (internal: true)"]
        TESTER["Tester-Bot (Sin Código)<br/>Drivers Web / H5 / API + 5 Personas"]
        DENOISE["Pipeline S1–S7<br/>Juez Independiente + Replay 2x"]
        FIXER["L2/L3 Fixer + Toolbox<br/>ScopeGuard + Regresión Cero Tokens"]
    end

    PR --> RUN -->|"X-Runner-Secret"| ORCH
    ORCH <--> PG
    ORCH --> SANDBOX
    TESTER --> DENOISE --> FIXER
    TESTER -.->|"Run Token"| GW
    DENOISE -.->|"Judge Token"| GW
    FIXER -.->|"Fixer Token"| GW
    ORCH -->|"Artefactos"| WEB
    JAN -.->|"Limpieza"| SANDBOX
    ORCH -->|"Resumen PR / CheckRun / Issue Multi-Repo / Draft PR"| PR
```

---

## ✨ Seis Pilares de Ingeniería

1. **🎭 Pruebas Ciegas con Sistema Dual (`@ai-qa/persona-engine`, `@ai-qa/drivers`)**: 5 personas integradas ([`configs/personas/`](./configs/personas)), inspección geométrica DOM para H5 (desbordamiento horizontal, objetivos `<44×44px`, elementos flotantes que ocultan botones) y auditoría OpenAPI/IDOR.
2. **🧪 Filtrado S1–S7 y Autocalibración (`@ai-qa/denoise-pipeline`)**: Comentar `/ai-qa ignore #BUG-xx --reason="..."` guarda automáticamente la regla en `.ai-qa/guardrails.md` dentro de la rama del PR.
3. **🛡️ `ScopeGuard` y Bucle Sin Regresiones (`@ai-qa/fixer-agent`, `@ai-qa/orchestrator`)**: Bloquea rutas prohibidas, lockfiles, eliminación de tests/aserciones, diffs `>400` líneas y secretos filtrados. Los Draft PR siempre apuntan a la rama de la feature, **nunca a `main`**.
4. **⚡ Soporte Nativo para DeepSeek y Multi-LLM (`@ai-qa/model-gateway`)**: Funciona de inmediato con una sola clave `DEEPSEEK_API_KEY`, o combínala con Claude / Gemini / OpenAI para evaluación cruzada S4 y corte de presupuesto HTTP 402.
5. **📊 Visor de Informes de 4 Vistas (`@ai-qa/report-web`)**: Sin login ni base de datos, con curva de preparación, línea temporal de personas, deslizador Antes/Después y auditoría de regresiones.
6. **🏆 Benchmark Dorado y 12 Puertas de Graduación (`@ai-qa/benchmark-evaluator`)**: Dos entornos sintéticos completos (16 defectos + 6 trampas de falsos positivos + 4 trampas de reparación) con evaluador automático.

---

## 🚀 Inicio Rápido en 5 Minutos

### Opción 1: Despliegue con Docker Compose (Imágenes GHCR)

```bash
git clone https://github.com/Lijiaxu1004/enterprise-ai-qa.git
cd enterprise-ai-qa
cp deploy/.env.example deploy/.env
# Edita deploy/.env con tu DEEPSEEK_API_KEY (o Claude/Gemini/OpenAI) y secretos aleatorios
docker compose --env-file deploy/.env -f deploy/docker-compose.platform.yml up -d
```

- 📊 **Visor de Informes**: `http://localhost:8080` ｜ 🩺 **Salud del Orquestador**: `http://localhost:4200/health`

### Opción 2: Verificación Local Completa (Sin Docker)

```bash
npm install
npm run qa:v1-verify
```

Ejecuta la compilación de los **15 workspaces**, verificación estricta de TypeScript, **16 suites / 48 pruebas** (incluyendo Headless Chrome real, sandbox Git local, GitOps y puerta de graduación de 6 rondas) y exportación de **7 JSON Schemas**.

---

## 🐙 Protocolo GitHub GitOps

| Disparador | Ejemplo | Acción de la Plataforma |
| :--- | :--- | :--- |
| **Etiqueta en PR** | Añadir `ai-qa:L1` / `ai-qa:L2` / `ai-qa:L3` | Ejecuta el sandbox aislado y actualiza el resumen del PR y CheckRun |
| **Ejecución Manual** | `/ai-qa run --mode=L2 --personas=mobile,pm` | Verifica permisos de escritura y ejecuta con el modo/personas indicados |
| **Ignorar Falso Positivo** | `/ai-qa ignore #BUG-02 --reason="Regla de negocio"` | Guarda la regla en `.ai-qa/guardrails.md` en la rama del PR |
| **Reanudar Tras Corte** | `/ai-qa resume --hint="Revisar estados"` | Reanuda una ejecución `Suspended` con la guía del desarrollador |
| **Nuevo Commit** | Evento `synchronize` del PR | Cancela la ejecución previa (`Superseded`) y relanza en el nuevo SHA |
| **Parada de Emergencia** | `/ai-qa stop` | Detiene la ejecución activa y limpia los contenedores |

---

## 📚 Documentación y Licencia

Consulta las especificaciones completas en [`docs/README.md`](./docs/README.md) y la [Guía de Despliegue en Producción](./docs/06-production-deployment-and-shadow-calibration.md).

¡Las contribuciones mediante Issues y PRs son bienvenidas! Si este proyecto aporta valor a tu equipo, apóyalo con una **⭐ Star**. Distribuido bajo licencia [MIT](./LICENSE).
