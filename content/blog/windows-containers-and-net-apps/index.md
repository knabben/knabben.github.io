+++
title = "Windows Containers and .NET apps"
description = "Build .NET and Go apps as Windows containers and run them on a Kubernetes cluster."
date = 2023-03-30
aliases = ["/2023/0330/"]

[taxonomies]
tags = ["kubernetes", "windows", "dotnet"]
series = ["Windows on Kubernetes"]

[extra]
migrated_from = "https://knabben.github.io/old-site/2023/0330/"
+++
## Introduction

What kind of workloads can you run on Windows clusters? That’s a common question. In this post we are going to check the possibilities, and how to build and run these services on a Windows cluster. There are plenty of examples in all languages and build processes spread over the Internet. This post lists some of them for quick review and reference.

To make your choice, here are a few points that compare both technologies. [Use](https://learn.microsoft.com/en-us/dotnet/standard/choosing-core-framework-server) .NET for your server application when:

- You have cross-platform needs.
- You’re targeting microservices.
- You’re using Docker containers.
- You need high-performance and scalable systems.
- You need side-by-side .NET versions per application.

Use .NET Framework for your server application when:

- Your app currently uses .NET Framework (recommendation is to extend instead of migrating).
- Your app uses third-party libraries or NuGet packages not available for .NET.
- Your app uses .NET Framework technologies that aren’t available for .NET.
- Your app uses a platform that doesn’t support .NET.

### .NET framework

Microsoft announced .NET in 2000 as the platform for Windows API development. The .NET Framework was the first development platform in this architecture. Its last released version is 4.8, and the project was discontinued in 2022. The most common use case is running an existing application that was not migrated, aka legacy workloads. A few technologies, like ASP.NET Web Forms applications, are supported only in the .NET Framework.

Apps are written in C#, F# or Visual Basic and compiled to Common Intermediate Language (CIL). The main resources are the Common Language Runtime (CLR) and the .NET Framework class library. The program only runs on Windows machines. Let’s start with the [examples](https://hub.docker.com/_/microsoft-dotnet-framework-samples/). Notice that only the WindowsServerCore SDK and Runtime are available, meaning the final OCI image will be around 4GB, so be patient with the download.

The first step is to build the image from a Dockerfile. It’s split into two stages: the first builds the binary with the SDK, and the second runs your ASP.NET application.

```dockerfile
FROM mcr.microsoft.com/dotnet/framework/sdk:4.8 AS build
WORKDIR /app

# copy csproj and restore as distinct layers
COPY *.sln .
COPY aspnetapp/*.csproj ./aspnetapp/
COPY aspnetapp/*.config ./aspnetapp/
RUN nuget restore

# copy everything else and build app
COPY aspnetapp/. ./aspnetapp/
WORKDIR /app/aspnetapp
RUN msbuild /p:Configuration=Release -r:False

FROM mcr.microsoft.com/dotnet/framework/aspnet:4.8 AS runtime
WORKDIR /inetpub/wwwroot
COPY --from=build /app/aspnetapp/. ./
```

The first thing to notice is that you need a Windows machine with Docker to build the image for the windows/amd64 architecture. I could not build these images using [buildx](https://github.com/kubernetes/kubernetes/blob/master/test/images/README.md#windows-test-images-considerations), but there’s probably a way. Expose the service, and port 8000:80 will be available for requests.

```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: aspdotnet
  labels:
    app: aspdotnet
spec:
  replicas: 1
  selector:
    matchLabels:
      app: aspdotnet
  template:
    metadata:
      labels:
        app: aspdotnet
    spec:
      nodeSelector:
        kubernetes.io/os: windows
      containers:
      - name: aspdotnet
        image: mcr.microsoft.com/dotnet/framework/samples:aspnetapp
        ports:
        - containerPort: 80
---
apiVersion: v1
kind: Service
metadata:
  name: aspdotnet
  labels:
    app: aspdotnet
spec:
  ports:
  - port: 8000
    targetPort: 80
  selector:
    app: aspdotnet
```

{{ <site.figure src="images/dotnetfw.png" alt="Default ASP.NET page in a browser" caption="The sample ASP.NET application" light={true} /> }}

### .NET app

.NET is a free, cross-platform, open source developer platform for building many kinds of apps. It’s divided into two parts:

- .NET SDK: Set of tools, libraries, and runtimes for developing, building, and testing apps.
- .NET Runtimes: Set of runtimes and libraries for running apps.

Again, the SDK is used to build the image and the runtime to run your workload. The steps in the [sample](https://github.com/dotnet/dotnet-docker) are different, though:

```dockerfile
FROM mcr.microsoft.com/dotnet/sdk:7.0 AS build
WORKDIR /source

# copy csproj and restore as distinct layers
COPY aspnetapp/*.csproj .
RUN dotnet restore --use-current-runtime

# copy everything else and build app
COPY aspnetapp/. .
RUN dotnet publish -c Release -o /app --use-current-runtime --self-contained false --no-restore

# final stage/image
FROM mcr.microsoft.com/dotnet/aspnet:7.0
WORKDIR /app
COPY --from=build /app .
ENTRYPOINT ["dotnet", "aspnetapp.dll"]
```

The `dotnet` CLI is available to build the project and run the final .dll. With `SqlConnection` it’s possible to connect to an MSSQL server, and the cool part is that it can run on [Windows](https://learn.microsoft.com/en-us/sql/linux/sql-server-linux-setup).

### Golang MSSQL

It’s possible to compile a Go app and run it on Windows as well. You need two things:

1. Compile a Windows-compatible PE32 binary with GOOS=windows GOARCH=amd64
2. Build a Windows-compatible image from the base `FROM mcr.microsoft.com/windows/nanoserver:1809`

Copy the binary and run it. For example, you can test the connection to an MSSQL database with this code:

```go
func main() {
        // Build connection string
        connString := fmt.Sprintf("server=%s;user id=%s;password=%s;port=%d;database=%s;", server, user, password, port, database)
        var err error

        // Create connection pool
        db, err = sql.Open("mssql", connString)
        if err != nil {
                log.Fatal("Error creating connection pool: ", err.Error())
        }

        ctx, stop := context.WithCancel(context.Background())
        defer stop()

        appSignal := make(chan os.Signal, 3)
        signal.Notify(appSignal, os.Interrupt)

        go func() {
                <-appSignal
                stop()
        }()

        Ping(ctx)
}
```

## Conclusion

The .NET Framework workload is a very specialized one, and the framework is deprecated. Still, there are a lot of legacy workloads, and only Windows nodes can run them. For new apps, it’s better to use .NET or a more modern cross-platform option.
