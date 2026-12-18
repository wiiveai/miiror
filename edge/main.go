// Command edge is miiror's server. It ends TLS itself, answers
// /api/readout from what the request alone reveals, and serves the client.
package main

import (
	"context"
	"log"
	"os/signal"
	"syscall"

	"github.com/wiiveai/miiror/edge/server"
)

func main() {
	log.SetFlags(log.LstdFlags | log.LUTC)
	cfg, err := server.FromEnv()
	if err != nil {
		log.Fatal(err)
	}
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	if err := server.Run(ctx, cfg); err != nil {
		log.Fatal(err)
	}
}
