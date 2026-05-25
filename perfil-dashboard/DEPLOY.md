# Publicar el dashboard con dominio propio

El proyecto ya esta listo para correr como servicio Node. Para que el dominio sea estable hay dos caminos.

## Camino recomendado: hosting + dominio

Este camino mantiene la pagina online aunque tu computadora este apagada.

1. Subir esta carpeta a GitHub.
2. Crear un Web Service en Render desde ese repositorio.
3. Render debe usar:
   - Build command: `npm install`
   - Start command: `npm start`
   - Health check path: `/api/health`
4. Configurar disco persistente:
   - Mount path: `/var/data`
   - Environment variable: `DATA_PATH=/var/data/dashboard-db.json`
5. Configurar la clave privada del administrador:
   - Environment variable: `ADMIN_CODE=tu-clave-segura`
6. Conectar dominio propio en Render.
7. En el panel donde compraste el dominio, crear el registro DNS que indique Render.

Render deja primero una URL estable tipo:

```text
https://perfil-dashboard.onrender.com
```

Despues se conecta un dominio propio, por ejemplo:

```text
https://perfiles.tu-dominio.com
```

## Camino alternativo: Cloudflare Tunnel permanente

Este camino usa tu computadora como servidor. El dominio funciona mientras la computadora y el servicio esten encendidos.

1. Comprar o tener un dominio.
2. Agregar ese dominio a Cloudflare.
3. Iniciar sesion:

```powershell
.\tools\cloudflared.exe tunnel login
```

4. Crear el tunel:

```powershell
.\tools\cloudflared.exe tunnel create perfil-dashboard
```

5. Copiar `cloudflare-tunnel.example.yml` a tu carpeta `.cloudflared`, cambiar:

```text
hostname: perfiles.tu-dominio.com
credentials-file: C:\Users\facuk\.cloudflared\perfil-dashboard.json
```

6. Crear el DNS:

```powershell
.\tools\cloudflared.exe tunnel route dns perfil-dashboard perfiles.tu-dominio.com
```

7. Correr el dashboard:

```powershell
node serve_dashboard.mjs
```

8. Correr el tunel:

```powershell
.\tools\cloudflared.exe tunnel run perfil-dashboard
```

## Importante

El archivo `data/dashboard-db.json` guarda perfiles, registros y cargas diarias. Quedo ignorado por Git para no subir datos reales por accidente.

Antes de usarlo con muchos alumnos reales, conviene pasar las claves y perfiles a autenticacion del lado servidor para que ningun dato privado quede expuesto en el navegador.
El proyecto ya valida el login contra el servidor cuando se abre con `http` o `https`; no publiques la carpeta como sitio estatico sin `serve_dashboard.mjs`.
