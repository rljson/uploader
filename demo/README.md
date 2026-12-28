<!--
@license
Copyright (c) rljson

Use of this source code is governed by terms that can be
found in the LICENSE file in the root of this package.
-->

# Demo

Uploads a catalog with three model years and shows that only the first one
travels whole.

```bash
pnpm install
pnpm exec vite-node demo/run.ts
```

The demo

1. generates a catalog of 1000 cars in 2030 and two more model years; every
   year adds 20 % of the cars, removes 10 % and changes 20 % of the prices
2. writes one file per model year
3. starts a master in memory
4. uploads each file with the command line, as version 1, 2 and 3
5. lists the versions the master holds

| Model year | Rows in the file | Rows sent | Bytes sent |
| ---------- | ---------------- | --------- | ---------- |
| 2030       | 109              | 110       | 127782     |
| 2031       | 229              | 122       | 58778      |
| 2032       | 429              | 202       | 73485      |

The first version sends its file and the row of its version. The data is the
same on every run, so the numbers are too.

## Options

| Option            | Meaning                                                    |
| ----------------- | ---------------------------------------------------------- |
| `--cars <n>`      | the cars of the first model year, 1000 by default          |
| `--years <n>`     | the number of model years, 3 by default                    |
| `--out <dir>`     | the folder of the files, a new temporary folder by default |
| `--master <url>`  | a master that is running already, instead of one in memory |
| `--route <route>` | the route of the master, `cars` by default                 |
| `--path <path>`   | its socket.io path, `/api/socket.io` by default            |

## Against a master of your own

Any server of `@rljson/server` with the option `upload` will do:

```bash
pnpm exec vite-node demo/run.ts --master http://localhost:8080
```

A second run against the same master sends nothing: every version is there
already, with the same data. With other options, e.g. another `--cars`, the
master keeps its version 1 and the demo stops.

The files stay in the folder of `--out`. Use them to try the command line by
hand, e.g. with `--check`; see the [README](../README.md#command-line).
