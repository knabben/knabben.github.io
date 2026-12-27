+++
title = "Secure gRPC services with mTLS"
description = "Create certificates with OpenSSL and use them to authenticate Go gRPC clients and servers with mTLS."
date = 2023-06-08
aliases = ["/2023/0608/"]

[taxonomies]
tags = ["grpc", "security", "tls"]
series = ["Secure services"]

[extra]
migrated_from = "https://knabben.github.io/old-site/2023/0608/"
+++
## Introduction

Authentication is part of the AAA (Authn, Authz, Audit) security framework, and a basic capability of every modern multi-tenant system. Using gRPC as the communication channel for east-west traffic gives developers built-in mechanisms that not only secure the traffic via TLS encryption, but also enable authentication using SSL/TLS X.509 certificates.

This post details and demonstrates a client/server implementation that uses gRPC as the communication protocol and these TLS certificates as channel credentials. If you run container workloads in production, projects like `cert-manager`, a CNCF project, can be used for PKI management inside Kubernetes clusters.

## TLS and SSL

SSL (Secure Sockets Layer) is a standard, now deprecated, technology used to establish an encrypted link between servers and clients. In 2015 it was deprecated in favor of TLS (now at version 1.3).

[Demystifying Cryptography with OpenSSL 3.0](https://www.packtpub.com/product/demystifying-cryptography-with-openssl-30/9781800560345) is a very good book on the topic. It details the symmetric cryptography used for strong message digests, message authentication codes, and generating symmetric cryptographic keys from passwords. On the other hand, there are asymmetric ciphers, used to generate public/private encryption keys, digital signatures, verification and X.509. Another subsection explains how these ciphers are agreed, communicated and used in TLS.

### Public Key Infrastructure

The goal of PKI (Public Key Infrastructure) is to manage public keys and digital certificates in a company’s infrastructure, in order to identify individuals and manage their access on a secure network.

The common components of this infrastructure are:

- Public/Private key pair
- Registration Authority
- Certificate Authority (CA)
- Certificate Store
- Certificate Revocation List (CRL)

A Registration Authority (RA) is an entity responsible for one or more of the following functions: the identification and authentication of the certificate participants. RAs DO NOT sign or issue certificates. Certificates here are data structures used for identity presentation and verification. X.509 is the format, and the core of TLS-based protocols (including software signing and VPNs).

The public key system relies on asymmetric cryptography, which consists of a public/private key pair. The CA certifies the ownership of key pairs by binding the public key to the identity of the entity. This binding is established through a process of registration and issuance of certificates by the CA. When you sign your own certificate, the certificate is said to be self-signed.

Browsers, for example, are developed with a built-in list of trusted roots (called a certificate/trust store; operating systems and apps maintain their own list). On a new request, they iterate through all certificates in the path (chain of trust), starting with the trust anchor, validating each certificate’s basic information and critical extensions.

The browser verifies the certificate’s signature using public-key cryptography, its validity period, and the Certificate Revocation Lists (CRLs) periodically published by the CA. Other fields, like the Issuer and the Subject (DNS based), are also checked.

{{ <site.figure src="images/pki.jpg" alt="Diagram of an admin requesting a certificate from a CA" caption="How a certificate is requested from and issued by a CA" light={true} /> }}

### TLS Handshake

{% <devlab.diagram id="secure-grpc-services-with-mtls-diagram-1" label="TLS handshake between client and server" description="The hellos and the encrypted certificate come first. After Change Cipher Spec, the application data is encrypted."> %}
sequenceDiagram
    participant 192.168.0.11
    participant 185.199.109.133

    192.168.0.11->>185.199.109.133: ClientHello (cipher suite/extensions)
    185.199.109.133-->>192.168.0.11: ack
    185.199.109.133->>192.168.0.11: ServerHello (send encrypted cert/done)
    192.168.0.11-->>185.199.109.133: ack
    192.168.0.11->>185.199.109.133: Change Cipher Spec
    192.168.0.11->>185.199.109.133: Application Data (HTTP/1.1)
{% </devlab.diagram> %}

The client starts with a ClientHello, negotiating the available ciphers and extensions. The server chooses the highest protocol version and TLS cipher, sends its X.509 certificate along with the other certs in the chain, and checks whether the client has a certificate to send as well. The server signs a small amount of data received from the client with its own private key (the pair of the public key in the cert). This way, the server proves that it owns the certificate.

At this step the client can send its own certificate for authentication by the server. This is known as [mutual TLS](#mutual-tls).

The change cipher spec protocol is used to alter the secret between the server and the client, and to let the other party know that it has generated the session key and is going to switch to encrypted communication.

{{ <site.figure src="images/handshake.png" alt="Wireshark capture of a TLS 1.3 handshake" caption="A TLS 1.3 handshake in Wireshark" light={true} /> }}

### X.509 certificate

- Signature Algorithm: crypto hash functions and digital signature algorithm used for signing.
- Issuer: The entity that signed the current certificate. DN format.
- Subject: The entity that the certificate identifies. DN format.
- Public-Key (2048 bit): The server’s public key.

```text
❯ openssl x509 -in opssec.in -noout -text
Certificate:
    Data:
        Version: 3 (0x2)                                                                                                               
        Serial Number:                                             
            03:9e:ec:17:c8:06:7f:8e:1f:5e:ee:99:0a:d0:b0:e7:ab:63                                                                      
        Signature Algorithm: sha256WithRSAEncryption                                                                                   
        Issuer: C = US, O = Lets Encrypt, CN = R3                                                                                     
        Validity                                                                                                                       
            Not Before: May 13 13:03:08 2023 GMT                                                                                       
            Not After : Aug 11 13:03:07 2023 GMT                                                                                       
        Subject: CN = opssec.in                                                                                                        
        Subject Public Key Info:                                   
            Public Key Algorithm: rsaEncryption                                                                                        
                Public-Key: (2048 bit)                                                                                                 
                Modulus:                                                                                                               
                ...
                Exponent: 65537 (0x10001)                          
        X509v3 extensions:                                         
            X509v3 Subject Key Identifier:                         
                63:4E:15:85:56:5A:A4:94:02:C2:16:42:A4:A5:97:9A:38:02:57:97                                                            
            X509v3 Authority Key Identifier:                       
                14:2E:B3:17:B7:58:56:CB:AE:50:09:40:E6:1F:AF:9D:8B:14:C2:C6                                                            
            X509v3 Subject Alternative Name:                       
                DNS:opssec.in, DNS:www.opssec.in                                                                                       
            CT Precertificate SCTs:                                
                Signed Certificate Timestamp:                      
                    Version   : v1 (0x0)                           
                    Log ID    : B7:3E:FB:24:DF:9C:4D:BA:75:F2:39:C5:BA:58:F4:6C:                                                       
                                5D:FC:42:CF:7A:9F:35:C4:9E:1D:09:81:25:ED:B4:99                                                        
                    Timestamp : May 13 14:03:08.122 2023 GMT                                                                           
                    Extensions: none                               
                    Signature : ecdsa-with-SHA256                                                                                      
                                30:45:02:21:00:C2:B1:43:FB:E6:F4:2B:43:B9:16:A5:                                                       
                                ...
```

The chain of trust is an ordered collection of signed certificates. For this certificate in particular, Let’s Encrypt has an Intermediate CA (R3) that signs opssec.in, and is itself signed by a Root CA (ISRG Root X1).

```text
❯ openssl verify -verbose -show_chain -trusted ./Builtin\ Object\ Token_ISRG\ Root\ X1 -trusted ./R3 ./opssec.in
opssec.in: OK
Chain:
depth=0: CN = opssec.in (untrusted)
depth=1: C = US, O = Lets Encrypt, CN = R3
depth=2: C = US, O = Internet Security Research Group, CN = ISRG Root X1
```

### Generating certificates

The best-known client tool for this task is `openssl`, an SSL/TLS toolkit widely used from the CLI to manage keys and certificates. Other tools exist, like [Cloudflare’s PKI and TLS toolkit](https://github.com/cloudflare/cfssl).

The first step is to create the CA certificate. This command generates the private key at the same time.

```bash
$ openssl req \
    -x509 \
    -nodes \ 
    -newkey rsa:4096 \
    -days 365 \ 
    -keyout tls/certs/root-keypair.pem \
    -out tls/certs/root-cert.pem \
    -subj "/CN=Root CA" \
```

The final Root CA is in `tls/certs/root-cert.pem`. You can use the magefile in this project, with the target `mage tls:genRootCA`, from [k8s-labs/labs/istio-security/1-grpc/mtls](https://github.com/knabben/k8s-labs/tree/main/labs/istio-security/1-grpc/mtls).

Generate the client CSR and certificate under `tls/certs/client-cert.pem` and `tls/certs/client-keypair.pem`:

```bash
# Client certificate using the CA to sign in

$ openssl req \
    -nodes \
    -newkey rsa:4096 \
    -keyout "tls/certs/client-keypair.pem" \
    -out "tls/certs/client-csr.pem" \
    -subj "/OU=client,CN=localhost"

$ openssl x509 \
    -req \
    -in "tls/certs/client-csr.pem" \
    -days 60 \
    -CAcreateserial \
    -CA "tls/certs/root-cert.pem" \
    -CAkey "tls/certs/root-keypair.pem" \
    -out "tls/certs/client-cert.pem" \
    -extfile "./tls/ext.conf"
```

Generate the server CSR and certificate under `tls/certs/server-cert.pem` and `tls/certs/server-keypair.pem`:

```bash
# Server CSR 

$ openssl req \
    -nodes \
    -newkey "rsa:4096" \
    -keyout "tls/certs/server-keypair.pem" \
    -out "tls/certs/server-csr.pem" \
    -subj "/OU=server,CN=localhost"

# Server certificate using the CA as well

$ openssl x509 \
    -req -in tls/certs/server-csr.pem\
    -days 365 \
    -CAcreateserial \
    -CA "tls/certs/root-cert.pem" \
    -CAkey "tls/certs/root-keypair.pem" \
    -out "tls/certs/server-cert.pem" \
    -extfile" "./tls/ext.conf"
```

{% <devlab.callout type="info"> %}
The `ext.conf` contains a subjectAltName extension for communication, since the CN hostname check is deprecated. Leave the IP as `0.0.0.0`, with the content being: `subjectAltName=DNS:localhost,IP:0.0.0.0`
{% </devlab.callout> %}

You can use the magefile in this project, with the target `mage tls:genClientCert || tls:genServerCert`, from [k8s-labs/labs/istio-security/1-grpc/mtls](https://github.com/knabben/k8s-labs/tree/main/labs/istio-security/1-grpc/mtls).

## gRPC

gRPC is a modern, high-performance Remote Procedure Call (RPC) framework with support for multiple languages. It has a simple schema definition, normally written with Protocol Buffers, and uses HTTP/2 as the communication protocol, which improves on HTTP by allowing multiplexed requests over a single connection, streaming interactions, etc. [gRPC](https://grpc.io) is a CNCF project at the Incubation level, and is widely used by other CNCF projects.

For this example, let’s use [Protobuf](https://protobuf.dev) as the schema and underlying message interchange format between the services. From the official FAQ: gRPC largely follows HTTP semantics over HTTP/2 but we explicitly allow for full-duplex streaming. We diverge from typical REST conventions as we use static paths for performance reasons during call dispatch as parsing call parameters from paths, query parameters and payload body adds latency and complexity. We have also formalized a set of errors that we believe are more directly applicable to API use cases than the HTTP status codes.

### Mutual TLS

gRPC has SSL/TLS integration and promotes the use of TLS to authenticate the server and to encrypt all the data exchanged between the client and the server. [This](https://medium.com/@mertkimyonsen/securing-grpc-connection-with-ssl-tls-certificate-using-go-db3852fe89dd) is a good post about the topic.

On the client side, we need to start a new pool of certificates and append the Root CA cert to it; this is used later in the configuration of the client request. We then load the X.509 key pair and client certificate, which is passed in the `tls.Config` and will be provided to the server as soon as it sends its own.

```go
var (
    rootCA  = "./tls/certs/root-cert.pem"
    cert    = "./tls/certs/client-cert.pem"
    keypair = "./tls/certs/client-keypair.pem"
)

func main() {
    pool := x509.NewCertPool()

	rootBytes, err := os.ReadFile(rootCA)
	if err != nil {
		return nil, err
	}

	if !pool.AppendCertsFromPEM(rootBytes) {
		return nil, err
	}

	certificate, err := tls.LoadX509KeyPair(*cert, *keypair)
	if err != nil {
		return nil, err
	}

	trsnportCred := credentials.NewTLS(&tls.Config{
		Certificates: []tls.Certificate{certificate},
		RootCAs:      pool,
	})

    conn, err := grpc.Dial("localhost:50051", grpc.WithTransportCredentials(transportCred))

    // ...
}
```

Using `grpc.WithTransportCredentials` makes the connection aware of the client cert and the cert pool when dialing the server.

On the server side, the setup is pretty similar. One important option, though, is the `config.ClientAuth` setting. It’s possible to allow the user to connect without a certificate, or to force them to send one with: `tls.RequireAndVerifyClientCert`

```go
var (
    rootCA = "./tls/certs/root-cert.pem"
    cert = "./tls/certs/server-cert.pem"
    keypair = "./tls/certs/server-keypair.pem"
)

func main() {
	pool := x509.NewCertPool()

	rootBytes, err := os.ReadFile(*rootCA)
	if err != nil {
		return nil, err
	}

	if !pool.AppendCertsFromPEM(rootBytes) {
		return nil, err
	}

	certificate, err := tls.LoadX509KeyPair(*cert, *keypair)
	if err != nil {
		return nil, err
	}

	// configuration of the certificate what we want to
	transportCred := credentials.NewTLS(&tls.Config{
		Certificates: []tls.Certificate{certificate},
		ClientAuth:   tls.RequireAndVerifyClientCert,
		ClientCAs:    pool,
	})

    server := grpc.NewServer(grpc.Creds(transportCred))
    
    // ...
}
```

Full code examples can be found in [this repo](https://github.com/knabben/k8s-labs/tree/main/labs/istio-security/1-grpc/mtls/grpc).

## Conclusion

PKI management is challenging in a microservice environment. The gRPC support for authentication with mTLS is pretty basic, and more robust and complete projects like SPIFFE can take care of the actual service identity management in a dynamic environment like Kubernetes. The real burden of managing the certificates (expiration, CN, lifecycle maintenance) must be automated in conjunction with the microservice that is going to use them.

What do you use? And what is your approach to managing service identity?
