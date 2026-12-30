import { createHash } from "node:crypto"
import { accessSync, constants, lstatSync, readFileSync, readdirSync, realpathSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { InputError } from "../model.ts"
import type { Profile, Project } from "./types.ts"

type Numpy = NonNullable<Project["numpy"]>
const stdlib = "lib/python3.12"
const site = stdlib + "/site-packages"
const version = "2.5.5"
const unsupported = `Use --numpy PATH with the Pointtake Parakeet venv (Linux x86-64, uv CPython 3.12 and NumPy ${version}).`

// Inspect files only. The first execution of this Python, including imports,
// happens in the sandbox. Never expose the venv or either site-packages tree.
function runtime(input: string, args: string[] = []): Numpy {
  if (!input || process.platform !== "linux" || process.arch !== "x64") throw new InputError(unsupported)
  try {
    const venv = realpathSync(resolve(input))
    const cfg = readFileSync(join(venv, "pyvenv.cfg"), "utf8")
    const python = /^version_info = (3\.12\.\d+)$/m.exec(cfg)?.[1]
    const bin = realpathSync(join(venv, "bin/python"))
    const base = dirname(dirname(bin))
    const pkgs = join(venv, site)
    if (!python || bin !== join(base, "bin/python3.12")) throw new InputError(unsupported)
    accessSync(bin, constants.X_OK)
    const metadata = readFileSync(join(pkgs, "numpy-" + version + ".dist-info/METADATA"), "utf8").split(/\r?\n/)
    if (!metadata.includes("Name: numpy") || !metadata.includes("Version: " + version))
      throw new InputError(unsupported)
    accessSync(join(pkgs, "numpy/__init__.py"))
    accessSync(join(pkgs, "numpy/_core/_multiarray_umath.cpython-312-x86_64-linux-gnu.so"))
    if (!readdirSync(join(pkgs, "numpy.libs")).some((file) => file.endsWith(".so")))
      throw new InputError(unsupported)
    accessSync(join(base, stdlib, "encodings/__init__.py"))
    if (!lstatSync(join(base, site)).isDirectory()) throw new InputError(unsupported)

    // Hash only mounted files. Compiled caches can change independently of
    // the sources, so Python uses a private cache directory at run time.
    const hash = createHash("sha256")
    function record(src: string, dest: string) {
      const stat = lstatSync(src)
      if (stat.isDirectory()) {
        for (const name of readdirSync(src).sort()) {
          if (name === "__pycache__" || join(dest, name) === "/py/" + site) continue
          record(join(src, name), join(dest, name))
        }
      } else if (stat.isFile()) {
        hash.update(JSON.stringify([dest, stat.size])).update(readFileSync(src))
      } else throw new InputError(unsupported)
    }
    function mount(src: string, dest: string) {
      if (realpathSync(src) !== src) throw new InputError(unsupported)
      record(src, dest)
      args.push("--ro-bind", src, dest)
    }
    mount(bin, "/py/bin/python3")
    mount(join(base, "lib/libpython3.12.so.1.0"), "/py/lib/libpython3.12.so.1.0")
    mount(join(base, stdlib), "/py/" + stdlib)
    args.push("--tmpfs", "/py/" + site)
    for (const name of ["numpy", "numpy.libs"]) mount(join(pkgs, name), join("/py", site, name))
    args.push("--remount-ro", "/py/" + site)
    return { venv, python, version, sha256: hash.digest("hex") }
  } catch {
    throw new InputError(unsupported)
  }
}

export function registerNumpy(input: string, profile: Profile) {
  const config = runtime(input)
  const fast = profile.checks.find((c) => c.id === "fast")!
  const probe = [
    "import numpy, sys",
    "print('Pointtake Python', sys.version.split()[0], 'NumPy', numpy.__version__)",
    `if sys.prefix != '/py' or numpy.__file__ != '/py/${site}/numpy/__init__.py':`,
    "    sys.exit('Python or NumPy was loaded from the wrong location.')",
    `if (sys.version.split()[0], numpy.__version__) != ('${config.python}', '${config.version}'):`,
    "    sys.exit('Python or NumPy changed. Inspect and register the environment again.')",
  ].join("\n")
  fast.setup = [["python3", "-IB", "-X", "pycache_prefix=/tmp/pycache", "-c", probe], ...(fast.setup ?? [])]
  fast.cases = [
    ...(fast.cases ?? []),
    {
      id: "audio-chunks",
      title: "Long audio keeps its clock and samples",
      test: "test_long_audio_keeps_clock_and_samples (test_parakeet.ParakeetTests.test_long_audio_keeps_clock_and_samples)",
    },
  ]
  return config
}

export function numpyBindings(config: Numpy, args: string[], env: Record<string, string>) {
  const current = runtime(config.venv, args)
  if (current.venv !== config.venv || current.python !== config.python || current.sha256 !== config.sha256)
    throw new InputError("Python or NumPy changed. Inspect --numpy PATH and register again with --replace.")
  env.PATH = "/py/bin:" + env.PATH
  env.PYTHONNOUSERSITE = "1"
  env.PYTHONPYCACHEPREFIX = "/tmp/pycache"
  env.OPENBLAS_NUM_THREADS = "1"
}
